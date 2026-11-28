// Les papercuts et la trajectoire des agents (v3.7), et la commande steward, côté moteur : store du plugin, état du flow, dialogues.
// Pas de `$` ici : register.tsx passe un PapercutsCx (fluxCx) et garde l'état (PapercutsEtat, créé par creePapercutsEtat).
import type { EngineInterface } from 'claude-code'

import type { Flow, FlowAgent } from '../../types'
import type { JournalEntry } from '../lib'
import { addPapercut, papercutBrief, papercutListText, parsePapercut, readPapercuts, stepTrajectoire, struggleHint, type Papercut, type Trajectoire } from '../papercut'
import { STEWARD_PATH, stewardSkill, type StewardEntree } from '../steward'
import { plural } from '../util'
import type { Avale } from '../erreurs'
import { graphOf, type CacheEtat } from '../cache/flux'
import { normalizePath, resolveProject, type Io, type ProjectRef } from '../cache/store'

type $ = EngineInterface

/** Les papercuts du flow courant et la trajectoire de ses sous-agents, tenus par register.tsx. */
export type PapercutsEtat = {
  /** Les papercuts signalés pendant le flow courant, fusionnés comme ceux du projet : pour le panneau, le rapport et le journal. */
  flowPapercuts: { flowId: string; list: Papercut[] }
  /** La trajectoire de chaque sous-agent du flow courant (par clé d'agent) : appels d'outils, échecs, série d'échecs en cours. */
  trajectoires: { flowId: string; parAgent: Map<string, Trajectoire> }
}

export const creePapercutsEtat = (): PapercutsEtat => ({ flowPapercuts: { flowId: '', list: [] }, trajectoires: { flowId: '', parAgent: new Map() } })

/** Le compte des papercuts que le panneau affiche (atom papercuts). */
type PapercutsVue = { flow: number; projet: number } | null

/** Ce que les papercuts demandent au moteur et à l'état de register.tsx ; les méthodes ne lèvent que comme $. */
export type PapercutsCx = {
  papercuts: PapercutsEtat
  cache: CacheEtat
  io: Io
  opts: { papercuts: boolean }
  store: { get: $['store']['get']; set: $['store']['set']; delete: $['store']['delete'] }
  fs: { read(path: string): Promise<string>; write(path: string, text: string): Promise<void> }
  now(): Promise<number>
  flow(): Promise<Flow | null>
  majPapercuts(change: (v: PapercutsVue) => PapercutsVue): Promise<unknown>
  setAgent(key: string, change: (a: FlowAgent) => FlowAgent): Promise<unknown>
  toast: $['ui']['toast']
  askOr(question: string, options: string[], fallback: { headless: string; dismissed: string }): Promise<string>
  scouts: Set<string>
  verifierAgents: Set<string>
  /** Garde la trace d'une erreur avalée par un `.catch` (doctor la montre) ; rend undefined, ou le repli. */
  avale: Avale
}

/** La clé du store des papercuts d'un projet : celle de son cache (resolveProject). */
const papercutsKey = (cle: string) => `papercuts:${cle}`

/** Le flow courant change (nouveau flow, ou rechargement du module) : papercuts du flow et trajectoires repartent de zéro. */
function papercutsFor(etat: PapercutsEtat, flowId: string) {
  if (etat.flowPapercuts.flowId !== flowId) Object.assign(etat.flowPapercuts, { flowId, list: [] })
  if (etat.trajectoires.flowId !== flowId) {
    etat.trajectoires.flowId = flowId
    etat.trajectoires.parAgent.clear()
  }
}

/** Les papercuts gardés pour un projet ; [] si le store est illisible. */
async function projectPapercuts(cx: PapercutsCx, ref: ProjectRef): Promise<Papercut[]> {
  return readPapercuts(await cx.store.get(papercutsKey(ref.cle)).catch(cx.avale('papercuts.lecture')))
}

/** Le projet des papercuts : celui du flow (son cache), sinon le dépôt de la session. */
async function papercutRef(cx: PapercutsCx): Promise<ProjectRef | undefined> {
  return cx.cache.flowRef ?? (await resolveProject(cx.io).catch(cx.avale('papercuts.projet')))
}

/** Le nom de qui signale : l'agent du plan, l'orchestrateur, un éclaireur, le vérificateur hors plan, sinon « sous-agent ». */
function papercutAuthor(cx: PapercutsCx, flow: Flow | null, agentId: string | undefined): string {
  if (!agentId) return 'orchestrateur'
  const a = flow?.agents.find(x => x.agentId === agentId)
  if (a) return a.name
  return cx.scouts.has(agentId) ? 'éclaireur' : cx.verifierAgents.has(agentId) ? 'vérificateur' : 'sous-agent'
}

/** Le papercut ajouté à la liste du flow en cours ; vu = combien de fois il a été signalé (1 hors flow). */
function addToFlow(etat: PapercutsEtat, live: Flow | null, p: Papercut): number {
  if (!live) return 1
  papercutsFor(etat, live.id)
  const r = addPapercut(etat.flowPapercuts.list, p)
  etat.flowPapercuts.list = r.list
  return r.vu
}

/**
 * L'outil papercut : le papercut validé (parsePapercut) est fusionné dans la liste du projet (store, clé papercuts:<cle>) et dans celle
 * du flow en cours ; l'erreur de validation est rendue telle quelle à l'agent.
 */
export async function papercutTool(cx: PapercutsCx, e: Record<string, unknown> & { agentId?: string }): Promise<string> {
  const flow = await cx.flow()
  const live = flow && flow.phase !== 'done' ? flow : null
  const le = new Date(await cx.now()).toISOString()
  const parsed = parsePapercut(e, { par: papercutAuthor(cx, flow, e.agentId), flow: flow?.title ?? '', le })
  if ('error' in parsed) return parsed.error
  const p = parsed.papercut
  let vu = addToFlow(cx.papercuts, live, p)
  const ref = await papercutRef(cx)
  let projet: number | undefined
  if (ref) {
    const r = addPapercut(await projectPapercuts(cx, ref), p)
    await cx.store.set(papercutsKey(ref.cle), r.list)
    vu = r.vu
    projet = r.list.length
  }
  const enFlow = cx.papercuts.flowPapercuts.list.length
  await cx.majPapercuts(v => ({ flow: enFlow, projet: projet ?? v?.projet ?? 0 }))
  return `revo-flow papercut : noté (${p.id}, vu ×${vu}) ; merci, continue ta tâche.`
}

/**
 * Au lancement d'un flow : papercuts du flow et trajectoires repartent de zéro, le panneau compte ceux du projet, et l'orchestrateur reçoit
 * les plus vus (5 au plus) ; rien avec l'option papercuts à off.
 */
export async function startPapercuts(cx: PapercutsCx, flowId: string): Promise<string | undefined> {
  papercutsFor(cx.papercuts, flowId)
  if (!cx.opts.papercuts) {
    await cx.majPapercuts(() => null)
    return undefined
  }
  const ref = await papercutRef(cx)
  const list = ref ? await projectPapercuts(cx, ref) : []
  await cx.majPapercuts(() => ({ flow: 0, projet: list.length }))
  return papercutBrief(list, 5) || undefined
}

/** Les papercuts connus du projet pour la fin du prompt d'un sous-agent (3 au plus) ; '' sans papercut, option à off ou en cas d'erreur. */
export async function agentPapercuts(cx: PapercutsCx): Promise<string> {
  if (!cx.opts.papercuts) return ''
  try {
    const ref = await papercutRef(cx)
    return ref ? papercutBrief(await projectPapercuts(cx, ref), 3) : ''
  } catch (err) {
    cx.avale('papercuts.brief')(err)
    return ''
  }
}

/** Les trajectoires des sous-agents du flow, dans l'ordre du plan : pour le rapport. */
export function trajectoiresOf(etat: PapercutsEtat, flow: Flow): { nom: string; appels: number; echecs: number }[] {
  if (etat.trajectoires.flowId !== flow.id) return []
  return flow.agents.flatMap(a => {
    const t = etat.trajectoires.parAgent.get(a.key)
    return t ? [{ nom: a.name, appels: t.appels, echecs: t.echecs }] : []
  })
}

/** Les papercuts du flow (copie) ; [] s'ils appartiennent à un autre flow. */
export const flowPapercutsOf = (etat: PapercutsEtat, flow: Flow): Papercut[] => (etat.flowPapercuts.flowId === flow.id ? [...etat.flowPapercuts.list] : [])

/** Ce que le journal garde des papercuts du flow (v3.7) : leur nombre et les échecs d'outils des sous-agents ; rien avec l'option à off. */
export function papercutFields(cx: { papercuts: PapercutsEtat; opts: { papercuts: boolean } }, flow: Flow): Pick<JournalEntry, 'papercuts' | 'echecsOutils'> {
  if (!cx.opts.papercuts) return {}
  return {
    papercuts: flowPapercutsOf(cx.papercuts, flow).length,
    echecsOutils: trajectoiresOf(cx.papercuts, flow).reduce((n, t) => n + t.echecs, 0),
  }
}

/** Un appel réussi après une alerte : l'agent n'est plus marqué « bloque ». */
async function clearBloque(cx: PapercutsCx, flow: Flow, who: string, before: Trajectoire | undefined) {
  if (before?.alerte || flow.agents.find(a => a.key === who)?.bloque) await cx.setAgent(who, ({ bloque: _b, ...a }) => a)
}

/**
 * La trajectoire d'un sous-agent après un appel d'outil : un échec allonge sa série, un succès l'efface. À 3 échecs de suite (ou la même
 * erreur deux fois), une alerte : un toast, l'agent marqué « bloque » dans le panneau, et le conseil (struggleHint) rendu avec le résultat.
 * Rend le résultat, complété ou non ; jamais d'exception.
 */
export async function trackTrajectoire<R extends { deny?: unknown; isError?: boolean; context?: readonly string[] }>(
  cx: PapercutsCx,
  flow: Flow,
  who: string,
  tool: string,
  ran: R,
  failed: boolean,
): Promise<R> {
  try {
    const etat = cx.papercuts
    papercutsFor(etat, flow.id)
    const before = etat.trajectoires.parAgent.get(who)
    const r = stepTrajectoire(before, { outil: tool, echec: failed, ...(failed ? { erreur: errorOf(ran) } : {}) })
    etat.trajectoires.parAgent.set(who, r.t)
    if (!failed) {
      await clearBloque(cx, flow, who, before)
      return ran
    }
    // Déjà signalé : la série continue de compter dans le panneau, sans nouvelle alerte.
    if (!r.alerte) {
      if (r.t.alerte) await cx.setAgent(who, a => (a.bloque ? { ...a, bloque: { ...a.bloque, outil: tool, suite: r.t.suite } } : a))
      return ran
    }
    const { outil, suite } = r.alerte
    const depuis = await cx.now()
    await cx.setAgent(who, a => ({ ...a, bloque: { outil, suite, depuis } }))
    const name = flow.agents.find(a => a.key === who)?.name ?? who
    cx.toast(`revo-flow : « ${name} » semble bloqué (${suite} échecs de suite, dernier : ${outil})`)
    return { ...ran, context: [...(ran.context ?? []), struggleHint(outil, suite)] }
  } catch (err) {
    cx.avale('papercuts.trajectoire')(err)
    // le suivi ne doit jamais gêner l'outil
    return ran
  }
}

/** Le texte d'un appel en échec : le refus, sinon le résultat en erreur tel que le modèle le lit. */
function errorOf(ran: { deny?: unknown; isError?: boolean }): string {
  const r = ran as { deny?: unknown; text?: unknown; result?: unknown }
  if (typeof r.deny === 'string') return r.deny
  if (typeof r.text === 'string') return r.text
  if (typeof r.result === 'string') return r.result
  try {
    return JSON.stringify(r.result ?? '').slice(0, 300)
  } catch {
    return ''
  }
}

/** Un agent relancé repart sans alerte : sa série d'échecs est remise à zéro (ses appels et échecs restent comptés). */
export function rearmTrajectoire(etat: PapercutsEtat, flowId: string, key: string) {
  if (etat.trajectoires.flowId !== flowId) return
  const t = etat.trajectoires.parAgent.get(key)
  if (!t) return
  const { derniereErreur: _d, ...rest } = t
  etat.trajectoires.parAgent.set(key, { ...rest, suite: 0, memeErreur: 0, alerte: false })
}

/**
 * /revo-flow papercuts : les papercuts signalés sur le projet courant. clear : effacés après confirmation (Effacer / Annuler ; sans personne
 * à qui demander ou dialogue fermé : rien n'est effacé).
 */
export async function papercutsCommand(cx: PapercutsCx, isClear: boolean): Promise<string> {
  const ref = await resolveProject(cx.io).catch(cx.avale('papercuts.projet'))
  if (!ref) return 'revo-flow papercuts : pas de projet git ici.'
  const list = await projectPapercuts(cx, ref)
  if (!isClear || !list.length) return papercutListText(list, ref.nom)
  const n = list.length
  const answer = await cx.askOr(`Effacer les ${plural(n, 'papercut')} de ${ref.nom} ?`, ['Effacer', 'Annuler'], { headless: 'Annuler', dismissed: 'Annuler' })
  if (answer !== 'Effacer') return `revo-flow papercuts · ${ref.nom} : rien n’a été effacé.`
  await cx.store.delete(papercutsKey(ref.cle))
  await cx.majPapercuts(v => (v ? { ...v, projet: 0 } : v))
  return `revo-flow papercuts · ${ref.nom} : ${plural(n, 'papercut')} effacé${n > 1 ? 's' : ''}.`
}

const STEWARD_RAPPEL =
  'Le fichier n’est pas commité : commite-le toi-même (/ship ne commite jamais les fichiers de .claude/). Il est lu par le suivi de /ship et /steward sur Mac et Linux, et par PR Steward dans le cloud ; pas par le suivi local sous Windows.'

/** Ce que revo-flow sait du projet pour les règles maison : papercuts, et commandes (si confirmées), instables et pièges de projet.verif. */
async function stewardEntree(cx: PapercutsCx, ref: ProjectRef): Promise<StewardEntree> {
  const papercuts = await projectPapercuts(cx, ref)
  const pv = (await graphOf(cx, ref).catch(cx.avale('cache.graphe', null)))?.projet.verif
  return { papercuts, commandes: pv?.confirme ? pv.commandes : [], instables: pv?.instables ?? [], pieges: pv?.pieges ?? [] }
}

/** Le message quand il n'y a rien à écrire : fichier absent et aucune règle, ou texte inchangé ; undefined sinon. */
function stewardRien(nom: string, existant: string | undefined, texte: string, regles: number): string | undefined {
  if (existant === undefined && !regles) return `revo-flow steward · ${nom} : aucune règle à écrire pour l’instant (ni papercut répété, ni commande de vérification confirmée, ni test instable).`
  if (texte === existant) return `revo-flow steward · ${nom} : ${STEWARD_PATH} est déjà à jour (${plural(regles, 'règle')}).`
  return undefined
}

/**
 * /revo-flow steward : écrit les règles maison de .claude/skills/steward/SKILL.md (stewardSkill) à partir des papercuts répétés du projet,
 * de ses commandes de vérification confirmées, de ses tests instables et de ses pièges. Le texte hors du bloc généré est gardé ; écriture
 * après confirmation (Écrire / Annuler ; sans personne à qui demander ou dialogue fermé : rien n'est écrit).
 */
export async function stewardCommand(cx: PapercutsCx): Promise<string> {
  const ref = await resolveProject(cx.io).catch(cx.avale('papercuts.projet'))
  if (!ref) return 'revo-flow steward : pas de projet git ici.'
  const chemin = `${normalizePath(ref.racine)}/${STEWARD_PATH}`
  const existant = await cx.fs.read(chemin).then(t => (typeof t === 'string' ? t : undefined), () => undefined)
  const { texte, regles } = stewardSkill(existant, await stewardEntree(cx, ref))
  const rien = stewardRien(ref.nom, existant, texte, regles)
  if (rien) return rien
  const answer = await cx.askOr(`Écrire ${STEWARD_PATH} dans ${ref.nom} (${plural(regles, 'règle')}) ?`, ['Écrire', 'Annuler'], { headless: 'Annuler', dismissed: 'Annuler' })
  if (answer !== 'Écrire') return `revo-flow steward · ${ref.nom} : rien n’a été écrit.`
  await cx.fs.write(chemin, texte)
  return `revo-flow steward · ${ref.nom} : ${STEWARD_PATH} écrit (${plural(regles, 'règle')}).\n${STEWARD_RAPPEL}`
}
