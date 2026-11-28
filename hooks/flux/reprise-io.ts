// La reprise après redémarrage côté moteur : choisir l'instantané à proposer, l'abandonner, et les consignes de la reprise. Les
// instantanés eux-mêmes sont dans reprise.ts. Pas de `$` ici : register.tsx passe un RepriseCx (fluxCx) ; la remise en place de
// l'état partagé (atoms, outils, panneau) reste dans register.tsx (resumeFlow, passé en `reprendre`).
import type { EngineInterface } from 'claude-code'

import type { Flow } from '../../types'
import { PLAN_TOOL } from '../lib'
import { SNAPSHOT_PREFIX, isBeforeLaunch, isUnfinished, readSnapshot, resumeQuestion, snapshotKey, type FlowSnapshot } from '../reprise'
import type { Comment } from '../verif/porte-base'
import { journalize, type JournalCx } from './journal-io'

type $ = EngineInterface

/** Ce que la reprise demande en plus du journal ; les méthodes ne lèvent que comme $. */
export type RepriseCx = JournalCx & {
  store: { get: $['store']['get']; set: $['store']['set']; delete: $['store']['delete']; keys: $['store']['keys'] }
  flow(): Promise<Flow | null>
  /** Le nom du projet de la session (en-tête projet · branche). */
  project(): Promise<string>
  askHow(question: string, options: string[], fallback: { headless: string; dismissed: string }): Promise<{ answer: string; how: Comment }>
  toast: $['ui']['toast']
  /** Reprendre : l'état partagé revient (resumeFlow de register.tsx). */
  reprendre(snap: FlowSnapshot): Promise<void>
  /** Arrête les preuves (serveur web, app mobile) de la porte de ce flow, si elle est encore en mémoire. */
  arretePreuves(flowId: string): Promise<void>
}

/** Le plus récent des instantanés non terminés de ce projet ; les instantanés illisibles sont effacés. */
async function latestSnapshot(cx: RepriseCx, project: string): Promise<FlowSnapshot | undefined> {
  let snap: FlowSnapshot | undefined
  for (const key of await cx.store.keys()) {
    if (!key.startsWith(SNAPSHOT_PREFIX)) continue
    const s = readSnapshot(await cx.store.get(key))
    if (!s) {
      await cx.store.delete(key)
      continue
    }
    // Un flow d'un autre projet attend qu'on rouvre Claude Code là-bas.
    if (s.flow.project !== project) continue
    if (!snap || s.savedAt > snap.savedAt) snap = s
  }
  return snap
}

/**
 * Au chargement, sans flow en mémoire : le plus récent des instantanés non terminés de ce projet est proposé (Reprendre ou
 * Abandonner). Sans personne à qui demander (-p, SDK) : Abandonner. Dialogue fermé, ou session pas encore prête : rien,
 * l'instantané attend le prochain démarrage. Un instantané illisible ou fini est effacé.
 */
export async function offerResume(cx: RepriseCx, isInteractive: boolean) {
  if (await cx.flow()) return
  const snap = await latestSnapshot(cx, await cx.project())
  if (!snap) return
  let answer = 'Abandonner'
  if (isInteractive) {
    const r = await cx.askHow(resumeQuestion(snap.flow), ['Reprendre', 'Abandonner'], { headless: '', dismissed: '' })
    answer = r.answer
  }
  // Un flow est parti pendant la question : il a la main, l'instantané reste pour le prochain démarrage.
  if (await cx.flow()) return
  if (answer === 'Reprendre') await cx.reprendre(snap)
  else if (answer === 'Abandonner') await abandonFlow(cx, snap)
}

/** Abandonner : le flow entre au journal comme arrêté, à l'heure de son dernier instantané, et l'instantané est effacé. */
async function abandonFlow(cx: RepriseCx, snap: FlowSnapshot) {
  const flow: Flow = { ...snap.flow, isStopped: true, endedAt: Math.max(snap.savedAt, snap.flow.startedAt) }
  // Le serveur de la preuve web est mort avec la session ; au cas où la porte de ce flow serait encore en mémoire, rien ne reste.
  await cx.arretePreuves(flow.id)
  await journalize(cx, flow, snap.lead, snap.entries.length).catch(cx.avale('reprise.journal'))
  await cx.store.delete(snapshotKey(flow.id))
  cx.toast(`revo-flow : flow « ${flow.title} » abandonné, inscrit au journal comme arrêté`)
}

/**
 * Les consignes de la reprise pour l'orchestrateur : reposer le plan s'il n'était pas lancé, sinon relancer chaque agent non terminé
 * (`relance` rend sa consigne, comme relaunch en silence), ou conclure si tous avaient fini.
 */
export async function repriseConsignes(snap: FlowSnapshot, flow: Flow, relance: (key: string) => Promise<string | undefined>): Promise<string[]> {
  if (isBeforeLaunch(snap.flow)) return [`Le plan n’était pas encore lancé : relis la demande et propose le plan avec l’outil ${PLAN_TOOL}.`, `Demande : ${flow.request}`]
  const todo: string[] = []
  for (const a of flow.agents.filter(isUnfinished)) {
    const line = await relance(a.key)
    if (line) todo.push(`- ${line}`)
  }
  if (todo.length) todo.unshift(`N’appelle plus l’outil ${PLAN_TOOL} : le plan est posé. Les agents sont morts avec la session ; leurs tâches faites restent cochées.`)
  else todo.push('Tous les agents avaient fini : vérifie l’ensemble et conclus.')
  return todo
}
