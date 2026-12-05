// La note de flow écrite dans le coffre (v3.9, US 7), côté entrées-sorties : après la porte, dans le premier coffre, avec le hub.
// Pas de `$` ici : register.tsx passe un CoffreNoteCx (fluxCx). Sans coffre, en lecture seule ou pour un flow arrêté : rien, sans disque.
import type { Entry, Flow, Lead } from '../../types'
import type { CoffreBilan, CoffreIndex, CoffreOptions, CoffreRaison } from '../../types/coffre'
import type { VerifJournal } from '../../types/verif'
import { flowCost } from '../budget'
import { coffreActif } from '../coffre'
import { HUB_FLOWS, majHubFlows, nomNoteFlow, renduNoteFlow, type LigneHub, type NoteFlowDeclare, type NoteFlowEntree } from '../coffre-note'
import { dayKey, euros, fmtDuration } from '../lib'
import { fichiersDuFlow, mentionFichiers, type GitFlow, type MarqueFlow } from '../livraison'
import type { Papercut } from '../papercut'
import { masqueSecrets } from '../secrets'
import { errText, relTo } from '../util'
import type { Gate } from '../verif/porte-base'
import { chargeCoffres, suiviDe, type CoffreCx, type CoffreEtat } from './coffre-io'
import { cheminRapport } from './journal-io'
import { flowPapercutsOf, type PapercutsEtat } from './papercuts-io'

/** Ce que la note de flow demande en plus du coffre : papercuts, fiches apprises, fichiers modifiés et porte du flow. */
export type CoffreNoteCx = CoffreCx & {
  papercuts: PapercutsEtat
  cache: { learned: { flowId: string; features: string[] } }
  entrees(): Promise<Entry[]>
  gate(): Gate | undefined
  /** La racine du dépôt du flow ; undefined hors dépôt. */
  racineProjet(): Promise<string | undefined>
  /** Ce que git disait à la fin du flow (relevé par finishFlow) ; null : git indisponible. Absent : la liste des outils, sans mention. */
  etatGit?(flowId: string): Promise<GitFlow>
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

/** Pourquoi la note ne s'écrit pas : flow arrêté ou coffre en lecture seule ; undefined si elle s'écrit. */
const empechement = (o: CoffreOptions, flow: Flow): CoffreRaison | undefined => (flow.isStopped ? 'arrete' : o.ecriture ? undefined : 'lecture-seule')

const lignePapercut = (p: Papercut): string => `${p.quoi} → ${p.obtenu}`

/** Le chemin d'un fichier du flow relatif à la racine du dépôt (vide s'il est ailleurs) ; sans racine connue, son chemin court. */
const relDe = (e: Entry, racine: string | undefined): string => (racine ? (relTo(racine, String(e?.path ?? '')) ?? '') : String(e?.rel ?? ''))

/** Les marques des outils dans le dépôt, relatives à sa racine ; celles d'ailleurs (chemin absolu ou « .. ») sont écartées. */
const marquesDe = (entrees: Entry[], racine: string | undefined): MarqueFlow[] =>
  entrees.flatMap(e => {
    const p = relDe(e, racine).replace(/\\/g, '/')
    return p !== '' && !/^(?:\.\.(?:\/|$)|\/|[A-Za-z]:)/.test(p) ? [{ p, rel: p, count: 1 }] : []
  })

/** Les fichiers de la note de flow : la même liste que le rapport (git quand il répond), avec ceux hors outils et la mention. */
async function fichiersNote(cx: CoffreNoteCx, flowId: string): Promise<Pick<NoteFlowEntree, 'fichiers' | 'horsOutils' | 'fichiersMention'>> {
  const racine = await cx.racineProjet().catch(() => undefined)
  // Sans racine, les marques ne sont pas des chemins du dépôt : git ne leur serait pas comparable.
  const liste = fichiersDuFlow(marquesDe(await cx.entrees(), racine), racine ? await cx.etatGit?.(flowId) : undefined)
  const mention = mentionFichiers(liste)
  return { fichiers: liste.fichiers.map(f => f.p), horsOutils: liste.fichiers.filter(f => f.horsOutils).map(f => f.p), ...(mention ? { fichiersMention: mention } : {}) }
}

/** Les critères du plan et le verdict du vérificateur pour chacun (absent : non jugé). */
function criteresDe(g: Gate | undefined): NonNullable<NoteFlowEntree['criteres']> {
  return (g?.criteres ?? []).map(c => {
    const v = g?.verdicts?.find(x => x.id === c.id)?.verdict
    return v ? { id: c.id, verdict: v } : { id: c.id }
  })
}

/** Ce qui est lu avant d'attendre la porte : un flow suivant peut démarrer pendant et remettre ces états à zéro. */
type Avant = Pick<NoteFlowEntree, 'fichiers' | 'horsOutils' | 'fichiersMention'> & { papercuts: string[]; fiches: string[]; gate: Gate | undefined; notes: string[]; rapport: string | undefined }

async function avantPorte(cx: CoffreNoteCx, flow: Flow, notes: string[]): Promise<Avant> {
  const learned = cx.cache.learned
  return {
    papercuts: flowPapercutsOf(cx.papercuts, flow).map(lignePapercut),
    ...(await fichiersNote(cx, flow.id)),
    fiches: learned.flowId === flow.id ? [...learned.features] : [],
    gate: cx.gate(),
    notes,
    // The same path writeRapport writes: the rapport waits for this note, so it cannot hand its path over.
    rapport: cheminRapport(await cx.io.home(), flow),
  }
}

/** La porte de la note : l'état du journal, ou ce qu'une porte verte n'a pas vu (v3.14) ; rien sans porte. */
function porteNote(verif: VerifJournal | undefined): { porte?: string } {
  return verif ? { porte: verif.vue ?? verif.etat } : {}
}

/** L'entrée du rendu : rien que du calculé (flow, porte, critères, durée, coût, fichiers, papercuts, fiches), et la déclaration de noter. */
function entreeNote(flow: Flow, lead: Lead, avant: Avant, verif: VerifJournal | undefined, gate: Gate | undefined, declare: NoteFlowDeclare | undefined): NoteFlowEntree {
  const fin = flow.endedAt ?? flow.startedAt
  return {
    titre: flow.title,
    date: dayKey(new Date(fin)),
    projet: flow.project,
    branche: flow.branch,
    ...porteNote(verif),
    criteres: criteresDe(gate),
    duree: fmtDuration(fin - flow.startedAt),
    cout: euros(flowCost(flow, lead)),
    fichiers: avant.fichiers,
    ...(avant.horsOutils?.length ? { horsOutils: avant.horsOutils } : {}),
    ...(avant.fichiersMention ? { fichiersMention: avant.fichiersMention } : {}),
    papercuts: avant.papercuts,
    notesLues: avant.notes,
    rapport: avant.rapport,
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

type Ecriture = Pick<CoffreBilan, 'ecrite' | 'raison' | 'erreur'>

/** Écrite par noter, ou par le filet (raison filet). */
const ecriteOu = (ecrite: string, declare: NoteFlowDeclare | undefined): Ecriture => (declare ? { ecrite } : { ecrite, raison: 'filet' })

/** La note écrite dans le premier coffre lisible ; coffre illisible : la raison, sans rien écrire. */
async function ecrisSiLisible(cx: CoffreNoteCx, flow: Flow, lead: Lead, verifP: Promise<VerifJournal | undefined>, notes: string[]): Promise<Ecriture> {
  const avant = await avantPorte(cx, flow, notes)
  const verif = await verifP.catch(() => undefined)
  const gate = [cx.gate(), avant.gate].find(g => g?.flowId === flow.id)
  const declare = prendDeclaration(cx.coffre, flow.id)
  const [index] = await chargeCoffres(cx, cx.opts.coffre)
  if (!index) return { raison: 'illisible' }
  return ecriteOu(await ecrisNote(cx, index, entreeNote(flow, lead, avant, verif, gate, declare)), declare)
}

/** La note de flow si elle peut s'écrire ; sinon pourquoi (la déclaration de noter est abandonnée) ; une écriture ratée est dite. */
async function ecriture(cx: CoffreNoteCx, flow: Flow, lead: Lead, verifP: Promise<VerifJournal | undefined>, notes: string[]): Promise<Ecriture> {
  const raison = empechement(cx.opts.coffre, flow)
  if (raison) {
    prendDeclaration(cx.coffre, flow.id)
    return { raison }
  }
  try {
    return await ecrisSiLisible(cx, flow, lead, verifP, notes)
  } catch (err) {
    signaleEcriture(cx, err)
    return { raison: 'erreur', erreur: masqueSecrets(errText(err)) }
  }
}

/**
 * Le bilan du coffre pour ce flow, en fin de flow : les notes servies et les tokens injectés (lus tout de suite : un flow suivant
 * remet le suivi à zéro), puis la note de flow, écrite une fois le verdict de la porte connu (verifP) : celle que l'orchestrateur a
 * déclarée avec noter, sinon le filet (flow/auto, du calculé seul). En lecture seule, flow arrêté ou coffre illisible : la raison, sans
 * écrire. Sans coffre : undefined, sans disque ni toast. Ne lève jamais.
 */
export async function finCoffre(cx: CoffreNoteCx, flow: Flow, lead: Lead, verifP: Promise<VerifJournal | undefined>): Promise<CoffreBilan | undefined> {
  if (!coffreActif(cx.opts.coffre)) return undefined
  const suivi = suiviDe(cx.coffre, flow.id)
  return { ...suivi, ...(await ecriture(cx, flow, lead, verifP, suivi.servies)) }
}

/** La note de flow seule (finCoffre) : le chemin écrit, ou undefined. */
export async function ecrireNoteFlow(cx: CoffreNoteCx, flow: Flow, lead: Lead, verifP: Promise<VerifJournal | undefined>): Promise<string | undefined> {
  return (await finCoffre(cx, flow, lead, verifP))?.ecrite
}
