// La note de flow écrite dans le coffre (v3.9, US 7), côté entrées-sorties : après la porte, dans le premier coffre, avec le hub.
// Pas de `$` ici : register.tsx passe un CoffreNoteCx (fluxCx). Sans coffre, en lecture seule ou pour un flow arrêté : rien, sans disque.
import type { Entry, Flow, Lead } from '../../types'
import type { CoffreIndex, CoffreOptions } from '../../types/coffre'
import type { VerifJournal } from '../../types/verif'
import { flowCost } from '../budget'
import { coffreActif } from '../coffre'
import { HUB_FLOWS, majHubFlows, nomNoteFlow, renduNoteFlow, type LigneHub, type NoteFlowDeclare, type NoteFlowEntree } from '../coffre-note'
import { dayKey, euros, fmtDuration } from '../lib'
import type { Papercut } from '../papercut'
import { masqueSecrets } from '../secrets'
import { errText } from '../util'
import type { Gate } from '../verif/porte-base'
import { chargeCoffres, type CoffreCx, type CoffreEtat } from './coffre-io'
import { flowPapercutsOf, type PapercutsEtat } from './papercuts-io'

/** Ce que la note de flow demande en plus du coffre : papercuts, fiches apprises, fichiers modifiés et porte du flow. */
export type CoffreNoteCx = CoffreCx & {
  papercuts: PapercutsEtat
  cache: { learned: { flowId: string; features: string[] } }
  entrees(): Promise<Entry[]>
  gate(): Gate | undefined
}

/** Les noms essayés au plus quand le disque a déjà le fichier que l'index ne connaissait pas. */
const ESSAIS = 20

/** La déclaration de noter pour ce flow, retirée de l'état ; undefined sans noter (le filet) ou si elle appartient à un autre flow. */
export function prendDeclaration(etat: CoffreEtat, flowId: string): NoteFlowDeclare | undefined {
  const d = etat.declaration
  if (d?.flowId !== flowId) return undefined
  etat.declaration = undefined
  return d.declare
}

/** La note s'écrit : au moins un coffre, écriture permise, flow non arrêté. */
const ecrit = (o: CoffreOptions, flow: Flow): boolean => coffreActif(o) && o.ecriture && !flow.isStopped

const lignePapercut = (p: Papercut): string => `${p.quoi} → ${p.obtenu}`

/** Les fichiers du flow dans le dépôt, relatifs à sa racine ; ceux d'ailleurs (chemin absolu ou « .. ») sont écartés. */
const fichiersDe = (entrees: Entry[]): string[] =>
  entrees.map(e => String(e?.rel ?? '').replace(/\\/g, '/')).filter(rel => rel !== '' && !/^(?:\.\.(?:\/|$)|\/|[A-Za-z]:)/.test(rel))

/** Les critères du plan et le verdict du vérificateur pour chacun (absent : non jugé). */
function criteresDe(g: Gate | undefined): NonNullable<NoteFlowEntree['criteres']> {
  return (g?.criteres ?? []).map(c => {
    const v = g?.verdicts?.find(x => x.id === c.id)?.verdict
    return v ? { id: c.id, verdict: v } : { id: c.id }
  })
}

/** Ce qui est lu avant d'attendre la porte : un flow suivant peut démarrer pendant et remettre ces états à zéro. */
type Avant = { papercuts: string[]; fichiers: string[]; fiches: string[]; gate: Gate | undefined }

async function avantPorte(cx: CoffreNoteCx, flow: Flow): Promise<Avant> {
  const learned = cx.cache.learned
  return {
    papercuts: flowPapercutsOf(cx.papercuts, flow).map(lignePapercut),
    fichiers: fichiersDe(await cx.entrees()),
    fiches: learned.flowId === flow.id ? [...learned.features] : [],
    gate: cx.gate(),
  }
}

/** L'entrée du rendu : rien que du calculé (flow, porte, critères, durée, coût, fichiers, papercuts, fiches), et la déclaration de noter. */
function entreeNote(flow: Flow, lead: Lead, avant: Avant, verif: VerifJournal | undefined, gate: Gate | undefined, declare: NoteFlowDeclare | undefined): NoteFlowEntree {
  const fin = flow.endedAt ?? flow.startedAt
  return {
    titre: flow.title,
    date: dayKey(new Date(fin)),
    projet: flow.project,
    branche: flow.branch,
    ...(verif ? { porte: verif.etat } : {}),
    criteres: criteresDe(gate),
    duree: fmtDuration(fin - flow.startedAt),
    cout: euros(flowCost(flow, lead)),
    fichiers: avant.fichiers,
    papercuts: avant.papercuts,
    fiches: avant.fiches,
    ...(declare ? { declare } : {}),
  }
}

/** Les noms des fichiers du dossier des notes de flow ; [] s'il n'existe pas encore. */
async function nomsDans(cx: CoffreNoteCx, dossier: string): Promise<string[]> {
  const l = await cx.io.fs.list(dossier).catch(() => [])
  return (Array.isArray(l) ? l : []).map(e => String((e as { name?: unknown })?.name ?? ''))
}

/** Un nom unique face au coffre (nomNoteFlow) et absent du disque : jamais un fichier écrasé. */
async function nomLibre(cx: CoffreNoteCx, dossier: string, entree: NoteFlowEntree, existants: string[]): Promise<string> {
  const pris = [...existants]
  for (let i = 0; i < ESSAIS; i++) {
    const nom = nomNoteFlow(entree.date, entree.titre, pris)
    if (!(await cx.io.fs.exists(`${dossier}/${nom}`))) return nom
    pris.push(nom)
  }
  throw new Error(`aucun nom libre dans ${dossier}`)
}

/** Le hub « Flows revo-flow » du dossier : créé, ou complété d'une ligne (seul fichier existant que revo-flow modifie). */
async function majHub(cx: CoffreNoteCx, dossier: string, date: string, ligne: LigneHub): Promise<void> {
  const chemin = `${dossier}/${HUB_FLOWS}.md`
  const avant = (await cx.io.fs.exists(chemin)) ? await cx.io.fs.read(chemin) : undefined
  const apres = majHubFlows(avant, date, ligne)
  if (apres !== avant) await cx.io.fs.write(chemin, apres)
}

/** Écrit la note dans <coffre>/<coffreDossier>/, puis le hub ; rend le chemin de la note. */
async function ecrisNote(cx: CoffreNoteCx, index: CoffreIndex, entree: NoteFlowEntree): Promise<string> {
  const dossier = `${index.racine}/${cx.opts.coffre.dossier}`
  const existants = [...index.notes.map(n => n.chemin), ...(index.exclues ?? []), ...(await nomsDans(cx, dossier))]
  const nom = await nomLibre(cx, dossier, entree, existants)
  const chemin = `${dossier}/${nom}`
  await cx.io.fs.write(chemin, masqueSecrets(renduNoteFlow(entree, index)))
  await majHub(cx, dossier, entree.date, { nom, ...(entree.porte ? { porte: entree.porte } : {}) })
  return chemin
}

/** Une écriture ratée : gardée pour doctor, et un seul toast par session. */
function signaleEcriture(cx: CoffreNoteCx, err: unknown): void {
  cx.avale('coffre.ecriture')(err)
  if (cx.coffre.toastEcriture) return
  cx.coffre.toastEcriture = true
  cx.toast(`revo-flow : note de flow non écrite dans le coffre (${masqueSecrets(errText(err))})`)
}

/**
 * La note de flow, écrite une fois le verdict de la porte connu (verifP) : celle que l'orchestrateur a déclarée avec noter, sinon le
 * filet (flow/auto, du calculé seul). Rien sans coffre, en lecture seule ou pour un flow arrêté (ni disque, ni toast) ; coffre illisible :
 * rien (le toast de lecture l'a dit). Rend le chemin écrit, ou undefined ; ne lève jamais.
 */
export async function ecrireNoteFlow(cx: CoffreNoteCx, flow: Flow, lead: Lead, verifP: Promise<VerifJournal | undefined>): Promise<string | undefined> {
  if (!ecrit(cx.opts.coffre, flow)) {
    prendDeclaration(cx.coffre, flow.id)
    return undefined
  }
  try {
    const avant = await avantPorte(cx, flow)
    const verif = await verifP.catch(() => undefined)
    const gate = [cx.gate(), avant.gate].find(g => g?.flowId === flow.id)
    const declare = prendDeclaration(cx.coffre, flow.id)
    const [index] = await chargeCoffres(cx, cx.opts.coffre)
    if (!index) return undefined
    return await ecrisNote(cx, index, entreeNote(flow, lead, avant, verif, gate, declare))
  } catch (err) {
    signaleEcriture(cx, err)
    return undefined
  }
}
