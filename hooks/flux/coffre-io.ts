// Le coffre Obsidian du mainteneur (v3.9), côté entrées-sorties : le parcours borné du disque, l'index gardé en mémoire.
// Pas de `$` ici : register.tsx passe un CoffreCx (fluxCx) et garde l'état (CoffreEtat, créé par creeCoffreEtat). Sans chemin de coffre,
// rien de ceci ne touche le disque ni ne montre quoi que ce soit : revo-flow se comporte comme en 3.8.0.
import type { EngineInterface } from 'claude-code'

import type { Flow } from '../../types'
import type { CoffreDoctor, CoffreIndex, CoffreNote, CoffreOptions } from '../../types/coffre'
import {
  BRIEF_NOTES,
  CHERCHER_LIGNES,
  COFFRE_NOTES_MAX,
  COFFRE_NOTE_OCTETS_MAX,
  COFFRE_PARCOURS_MS,
  COFFRE_TOOL,
  EXTRAIT_NOTES,
  briefCoffre,
  buildCoffreIndex,
  chercherTexte,
  coffreActif,
  dossierModeles,
  estExclu,
  extraitAgent,
  lireTexte,
  noteExclue,
  notesServies,
  parseNote,
  resoudreCoffres,
  searchCoffre,
  trouveNote,
  type CoffreTrouve,
} from '../coffre'
import { lisNoter, type NoteFlowDeclare } from '../coffre-note'
import { masqueSecrets } from '../secrets'
import type { Avale } from '../erreurs'
import { CACHE_TOOL } from '../lib'
import { tokensOf } from '../cache/graph'
import { errText } from '../util'
import { normalizePath, type Io } from '../cache/store'

type $ = EngineInterface

/** Les notes lues en parallèle, par lot. */
const LOT = 20

/** L'index d'un coffre gardé en mémoire, avec ce qui dit qu'il est encore juste. */
type Memo = { signature: string; index: CoffreIndex }

/**
 * Ce que le coffre garde entre deux appels, tenu par register.tsx : les index par racine, le toast de lecture déjà montré, celui
 * d'écriture, la déclaration de noter du flow en cours (retirée quand sa note est écrite ou abandonnée) et le suivi du flow.
 */
export type CoffreEtat = {
  index: Map<string, Memo>
  toastMontre: boolean
  toastEcriture?: boolean
  declaration?: { flowId: string; declare: NoteFlowDeclare }
  suivi?: CoffreSuivi
}

/** Ce que le coffre a servi pendant un flow : remis à zéro à chaque lancement, comme les papercuts. */
export type CoffreSuivi = { flowId: string; servies: string[]; injecte: number }

export const creeCoffreEtat = (): CoffreEtat => ({ index: new Map(), toastMontre: false, suivi: { flowId: '', servies: [], injecte: 0 } })

/** Le suivi remis à zéro pour le flow qui démarre. */
export function suiviPour(etat: CoffreEtat, flowId: string): void {
  etat.suivi = { flowId, servies: [], injecte: 0 }
}

/** Ce que le coffre a servi au flow : une copie, vide si le suivi appartient à un autre flow. */
export function suiviDe(etat: CoffreEtat, flowId: string): { servies: string[]; injecte: number } {
  const s = etat.suivi
  return s?.flowId === flowId ? { servies: [...s.servies], injecte: s.injecte } : { servies: [], injecte: 0 }
}

/** Compte un texte injecté au modèle et les notes qu'il sert ; rend le texte tel quel. */
export function compte(etat: CoffreEtat, texte: string, notes: string[] = []): string {
  const s = etat.suivi ?? (etat.suivi = { flowId: '', servies: [], injecte: 0 })
  s.injecte += tokensOf(texte)
  s.servies.push(...notes.filter(n => !s.servies.includes(n)))
  return texte
}

/** Un brief ou un extrait compté, avec les notes dont il porte la ligne. */
const servi = (etat: CoffreEtat, texte: string, trouves: CoffreTrouve[]): string => compte(etat, texte, notesServies(trouves, texte))

/** Ce que le coffre demande au moteur et à l'état de register.tsx ; les méthodes ne lèvent que comme $. */
export type CoffreCx = {
  coffre: CoffreEtat
  io: Io
  opts: { coffre: CoffreOptions }
  /** Le nom du projet courant : la recherche double ses notes. */
  project(): Promise<string>
  /** Le flow courant : noter ne vaut que pendant un flow. */
  flow(): Promise<Flow | null>
  toast: $['ui']['toast']
  /** Garde la trace d'une erreur avalée par un `.catch` (doctor la montre) ; rend undefined, ou le repli. */
  avale: Avale
}

/** Un fichier .md retenu au parcours : chemin relatif au coffre, taille et date de modification. */
type Fichier = { rel: string; size: number; mtimeMs: number }
type Entree = { name: string; kind: string; size: number; mtimeMs: number; isLink?: boolean }
type Parcours = { fichiers: Fichier[]; tronque: boolean; coupe: boolean }

const nomDe = (racine: string): string => normalizePath(racine).split('/').filter(Boolean).pop() ?? racine
const joint = (dir: string, nom: string): string => (dir === '' ? nom : `${dir}/${nom}`)
const cheminDe = (racine: string, dir: string): string => (dir === '' ? racine : `${racine}/${dir}`)
const parChemin = (a: Fichier, b: Fichier): number => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)

/** Une erreur de lecture : gardée pour doctor, et un seul toast par session. */
function signale(cx: CoffreCx, racine: string, err: unknown): void {
  cx.avale('coffre.lecture')(err)
  if (cx.coffre.toastMontre) return
  cx.coffre.toastMontre = true
  cx.toast(`revo-flow : coffre introuvable (${nomDe(racine)}), flow sans coffre`)
}

/** Le contenu d'un dossier ; celui de la racine fait échouer le chargement, un sous-dossier illisible est sauté. */
async function liste(cx: CoffreCx, chemin: string, racine: boolean): Promise<Entree[]> {
  if (racine) return (await cx.io.fs.list(chemin)) as Entree[]
  return ((await cx.io.fs.list(chemin).catch(cx.avale('coffre.lecture', []))) as Entree[]) ?? []
}

/** Ce que le parcours fait d'une entrée : un dossier à descendre, une note à garder, ou rien. */
function classe(e: Entree, rel: string, exclus: string[], modeles: string | undefined): 'dir' | 'note' | undefined {
  if (e.isLink || estExclu(rel, exclus, modeles)) return undefined
  if (e.kind === 'dir') return 'dir'
  return e.kind === 'file' && /\.md$/i.test(e.name) && e.size <= COFFRE_NOTE_OCTETS_MAX ? 'note' : undefined
}

/** Range les entrées d'un dossier dans la pile et la liste ; faux quand le plafond de notes est atteint. */
function range(p: Parcours, pile: string[], dir: string, entrees: Entree[], exclus: string[], modeles: string | undefined): boolean {
  for (const e of entrees) {
    const rel = joint(dir, e.name)
    const k = classe(e, rel, exclus, modeles)
    if (k === 'dir') pile.push(rel)
    if (k !== 'note') continue
    if (p.fichiers.length >= COFFRE_NOTES_MAX) return false
    p.fichiers.push({ rel, size: e.size, mtimeMs: e.mtimeMs })
  }
  return true
}

/** Le parcours récursif des .md, dossiers exclus sautés ; coupé au plafond de notes ou à l'échéance (horloge du contexte). */
async function parcours(cx: CoffreCx, racine: string, exclus: string[], modeles: string | undefined, echeance: number): Promise<Parcours> {
  const p: Parcours = { fichiers: [], tronque: false, coupe: false }
  const pile = ['']
  while (pile.length > 0 && !p.tronque) {
    if ((await cx.io.now()) > echeance) p.coupe = p.tronque = true
    else {
      const dir = pile.pop()!
      p.tronque = !range(p, pile, dir, await liste(cx, cheminDe(racine, dir), dir === ''), exclus, modeles)
    }
  }
  return p
}

/** Ce qui change quand une note change : le nombre de notes et la date de modification la plus récente. */
const signatureDe = (fichiers: Fichier[]): string => `${fichiers.length}:${fichiers.reduce((m, f) => Math.max(m, f.mtimeMs), 0)}`

/** Une note lue et analysée ; « exclue » si revo-flow: non ou tag prive ; undefined si elle est illisible ou trop grosse. */
async function lisNote(cx: CoffreCx, racine: string, f: Fichier): Promise<CoffreNote | 'exclue' | undefined> {
  const texte = await cx.io.fs.read(`${racine}/${f.rel}`).catch(cx.avale('coffre.lecture'))
  if (typeof texte !== 'string' || texte.length > COFFRE_NOTE_OCTETS_MAX) return undefined
  return parseNote(f.rel, texte) ?? 'exclue'
}

/** Les notes des fichiers, lues par lots ; la lecture s'arrête à l'échéance (coupe devient vrai). */
async function lisNotes(cx: CoffreCx, racine: string, fichiers: Fichier[], echeance: number): Promise<{ notes: CoffreNote[]; exclues: string[]; coupe: boolean }> {
  const notes: CoffreNote[] = []
  const exclues: string[] = []
  for (let i = 0; i < fichiers.length; i += LOT) {
    if ((await cx.io.now()) > echeance) return { notes, exclues, coupe: true }
    const lot = fichiers.slice(i, i + LOT)
    const lues = await Promise.all(lot.map(f => lisNote(cx, racine, f)))
    lues.forEach((n, j) => (n === 'exclue' ? exclues.push(lot[j]!.rel) : n && notes.push(n)))
  }
  return { notes, exclues, coupe: false }
}

/** Le dossier des modèles d'Obsidian, lu dans .obsidian/templates.json ; undefined s'il n'y en a pas. */
async function modelesDe(cx: CoffreCx, racine: string): Promise<string | undefined> {
  return dossierModeles(await cx.io.fs.read(`${racine}/.obsidian/templates.json`).catch(() => undefined))
}

/** Lève si la racine n'est pas un dossier lisible. */
async function verifieDossier(cx: CoffreCx, racine: string): Promise<void> {
  if ((await cx.io.fs.stat(racine)).kind !== 'dir') throw new Error(`pas un dossier : ${racine}`)
}

/** L'index d'un coffre ; lève si le dossier est introuvable, n'est pas un dossier ou refuse l'accès. */
async function construit(cx: CoffreCx, racine: string, exclus: string[]): Promise<CoffreIndex> {
  await verifieDossier(cx, racine)
  const echeance = (await cx.io.now()) + COFFRE_PARCOURS_MS
  const p = await parcours(cx, racine, exclus, await modelesDe(cx, racine), echeance)
  p.fichiers.sort(parChemin)
  const signature = signatureDe(p.fichiers)
  const valide = memoValide(cx.coffre.index.get(racine), p, signature)
  if (valide) return valide
  return await indexe(cx, racine, p, signature, echeance)
}

/** L'index gardé s'il est encore juste : parcours complet et même signature ; undefined sinon. */
const memoValide = (memo: Memo | undefined, p: Parcours, signature: string): CoffreIndex | undefined =>
  !p.coupe && memo?.signature === signature ? memo.index : undefined

/** Les notes lues et indexées ; l'index n'est gardé que si ni le parcours ni la lecture n'ont été coupés. */
async function indexe(cx: CoffreCx, racine: string, p: Parcours, signature: string, echeance: number): Promise<CoffreIndex> {
  const lues = await lisNotes(cx, racine, p.fichiers, echeance)
  const coupe = p.coupe || lues.coupe
  const index = buildCoffreIndex(nomDe(racine), racine, lues.notes, p.tronque || coupe, lues.exclues)
  garde(cx.coffre, racine, coupe ? undefined : { signature, index })
  return index
}

/** Garde l'index en mémoire ; un index coupé par l'échéance (memo absent) n'est pas gardé : il serait faux la fois suivante. */
function garde(etat: CoffreEtat, racine: string, memo: Memo | undefined): void {
  if (memo) etat.index.set(racine, memo)
  else etat.index.delete(racine)
}

/**
 * L'index d'un coffre (déjà résolu : chemin normalisé), réutilisé tel quel si rien n'a changé. Introuvable, pas un dossier ou accès
 * refusé : un seul toast par session, l'erreur avalée (coffre.lecture), undefined ; ne lève jamais.
 */
export async function chargeCoffre(cx: CoffreCx, racine: string, exclus: string[]): Promise<CoffreIndex | undefined> {
  try {
    return await construit(cx, racine, exclus)
  } catch (err) {
    signale(cx, racine, err)
    return undefined
  }
}

/**
 * Les index des coffres de l'option. Sans chemin : [] tout de suite, sans aucun accès disque ni toast (sans coffre, revo-flow est celui
 * de la 3.8.0). Un chemin refusé (dossier personnel, racine d'un disque, pas absolu) ou illisible : le même toast unique.
 */
export async function chargeCoffres(cx: CoffreCx, options: CoffreOptions): Promise<CoffreIndex[]> {
  if (options.chemins.length === 0) return []
  const r = resoudreCoffres(options.chemins, await cx.io.home())
  for (const x of r.refuses) signale(cx, x.chemin, new Error(x.raison))
  const res: CoffreIndex[] = []
  for (const racine of r.ok) {
    const index = await chargeCoffre(cx, racine, options.exclus)
    if (index) res.push(index)
  }
  return res
}

// ── US 4, 5, 6 : brief, extrait par agent, outil ─────────────────────────

/** Les coffres lus et ce que la demande y trouve (max notes par coffre) ; [] si aucun coffre n'est lisible. */
async function cherche(cx: CoffreCx, demande: string, max: number): Promise<CoffreTrouve[]> {
  const indexes = await chargeCoffres(cx, cx.opts.coffre)
  const nom = await cx.project().catch(() => '')
  return indexes.map(index => ({ index, recherche: searchCoffre(index, demande, { nom }, max) }))
}

/**
 * Au lancement d'un flow : le bloc « Coffre » à ajouter au context, après le brief du cache et avant les papercuts ([] ou un texte).
 * Le suivi du flow (notes servies, tokens injectés) repart de zéro. Sans coffre : [] tout de suite, sans disque ni toast ; coffre illisible : [] (le toast unique l'a dit). Ne lève jamais.
 */
export async function startCoffre(cx: CoffreCx, demande: string, flowId = ''): Promise<string[]> {
  suiviPour(cx.coffre, flowId)
  if (!coffreActif(cx.opts.coffre)) return []
  try {
    const trouves = await cherche(cx, String(demande ?? ''), BRIEF_NOTES)
    return trouves.length ? [servi(cx.coffre, briefCoffre(trouves, masqueSecrets), trouves)] : []
  } catch (err) {
    cx.avale('coffre.depart')(err)
    return []
  }
}

type AgentMission = { tasks?: { title?: string }[] } | undefined

const titreDe = (t: { title?: string } | undefined): string => String(t?.title ?? '')
const titresDe = (a: AgentMission): string[] => (a?.tasks ?? []).map(titreDe)
/** La mission d'un sous-agent : son prompt et les titres de ses tâches. */
const missionDe = (a: AgentMission, prompt: unknown): string => [typeof prompt === 'string' ? prompt : '', ...titresDe(a)].join('\n')
const finPrompt = (texte: string): string => (texte ? `\n\n${texte}` : '')

/**
 * La fin du prompt d'un sous-agent : « \n\n » et les notes que sa mission (prompt et titres de tâches) cite, ou '' (pas de coffre,
 * rien ne correspond, erreur). Ne lève jamais.
 */
export async function agentCoffre(cx: CoffreCx, a: AgentMission, prompt: unknown): Promise<string> {
  if (!coffreActif(cx.opts.coffre)) return ''
  try {
    const trouves = await cherche(cx, missionDe(a, prompt), EXTRAIT_NOTES)
    return finPrompt(servi(cx.coffre, extraitAgent(trouves, masqueSecrets), trouves))
  } catch (err) {
    cx.avale('coffre.agent')(err)
    return ''
  }
}

/** Un appel de l'outil coffre, tel que le hook le reçoit. */
export type CoffreAppel = Record<string, unknown> & { agentId?: string }

const INDISPONIBLE = 'revo-flow coffre : coffre indisponible (introuvable ou illisible) ; continue sans.'

/** chercher : requete → CHERCHER_LIGNES notes au plus. */
async function chercherCoffre(cx: CoffreCx, e: CoffreAppel): Promise<string> {
  const requete = typeof e.requete === 'string' ? e.requete.trim() : ''
  if (!requete) return 'revo-flow coffre : chercher demande une requete (mots-clés).'
  const trouves = await cherche(cx, requete, CHERCHER_LIGNES)
  return trouves.length ? compte(cx.coffre, chercherTexte(trouves, requete, masqueSecrets)) : INDISPONIBLE
}

/** La note demandée exclue par les réglages, dans l'un des coffres. */
async function exclueQuelquePart(cx: CoffreCx, indexes: CoffreIndex[], demande: string): Promise<boolean> {
  for (const index of indexes) if (noteExclue(index, demande, cx.opts.coffre.exclus, await modelesDe(cx, index.racine))) return true
  return false
}

/** lire : note (nom, alias ou chemin) et partie → la note relue sur le disque, par parties ; exclue ou introuvable, dit en texte. */
async function lireCoffre(cx: CoffreCx, e: CoffreAppel): Promise<string> {
  const demande = texteDe(e.note)
  if (!demande) return 'revo-flow coffre : lire demande une note (nom ou chemin relatif au coffre).'
  const indexes = await chargeCoffres(cx, cx.opts.coffre)
  if (indexes.length === 0) return INDISPONIBLE
  return await lireDans(cx, indexes, demande, e.partie)
}

const texteDe = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** La note demandée dans les coffres lus : exclue, introuvable, ou relue sur le disque, la partie demandée. */
async function lireDans(cx: CoffreCx, indexes: CoffreIndex[], demande: string, partie: unknown): Promise<string> {
  if (await exclueQuelquePart(cx, indexes, demande)) return `revo-flow coffre : « ${demande} » est exclue par les réglages.`
  const t = trouveNote(indexes, demande)
  if (!t) return `revo-flow coffre : aucune note « ${demande} » ; essaie chercher.`
  const texte = await cx.io.fs.read(`${t.index.racine}/${t.note.chemin}`)
  return lue(cx.coffre, t.note, lireTexte(t.index, t.note, texte, Number(partie ?? 1), masqueSecrets))
}

/** Une réponse de lire comptée ; la note n'est servie que si une partie a été rendue (pas exclue, pas hors limites). */
const lue = (etat: CoffreEtat, note: CoffreNote, rendu: string): string => compte(etat, rendu, rendu.startsWith('# ') ? [note.nom] : [])

const NOTER_AGENT = 'revo-flow coffre : noter est réservé à l’orchestrateur ; mets tes décisions et pièges dans ta réponse finale, il les notera.'
const NOTER_LECTURE = 'revo-flow coffre : coffre en lecture seule (coffreEcriture à non) ; noter n’écrit rien, garde tes décisions pour ta réponse.'
const NOTER_SANS_FLOW = 'revo-flow coffre : aucun flow en cours ; noter prépare la note d’un flow /revo-flow, avant sa conclusion.'
const NOTER_VIDE = 'revo-flow coffre : noter attend au moins resume, fait, decisions ou pieges.'

/**
 * noter : la déclaration de l'orchestrateur (lisNoter) gardée pour le flow en cours, en mémoire ; elle remplace la précédente du même
 * flow. Rien n'est écrit ici : la note l'est après la porte (ecrireNoteFlow). Refusé à un sous-agent, en lecture seule et hors flow.
 */
export async function noterCoffre(cx: CoffreCx, e: CoffreAppel): Promise<string> {
  const refus = refusNoter(cx, e)
  if (refus) return refus
  const flow = await cx.flow()
  if (!enCours(flow)) return NOTER_SANS_FLOW
  const declare = lisNoter(e)
  if (declarationVide(declare)) return NOTER_VIDE
  return garderDeclaration(cx.coffre, flow, declare)
}

/** Sous-agent ou lecture seule : le refus ; undefined si l'orchestrateur peut noter. */
const refusNoter = (cx: CoffreCx, e: CoffreAppel): string | undefined => (e.agentId ? NOTER_AGENT : cx.opts.coffre.ecriture ? undefined : NOTER_LECTURE)
const enCours = (flow: Flow | null): flow is Flow => !!flow && flow.phase !== 'done' && !flow.isStopped
const CHAMPS_NOTER = ['resume', 'fait', 'decisions', 'pieges'] as const
const declarationVide = (d: NoteFlowDeclare): boolean => !CHAMPS_NOTER.some(k => Boolean(d[k]))

/** La déclaration gardée pour le flow, à la place de la précédente du même flow. */
function garderDeclaration(etat: CoffreEtat, flow: Flow, declare: NoteFlowDeclare): string {
  const remplace = etat.declaration?.flowId === flow.id
  etat.declaration = { flowId: flow.id, declare }
  return `revo-flow coffre : ${remplace ? 'déclaration remplacée' : 'noté'} ; la note « ${flow.title} » sera écrite dans le coffre après la porte, avec son verdict.`
}

const ACTIONS = new Map<string, (cx: CoffreCx, e: CoffreAppel) => Promise<string>>([
  ['chercher', chercherCoffre],
  ['lire', lireCoffre],
  ['noter', noterCoffre],
])

/**
 * L'outil coffre : chercher et lire pour tous, dans un flow ou hors flow ; noter délègue à noterCoffre. Chaque appel porte ce qu'il
 * lui faut (action, requete, note, partie) : seul l'index est gardé en mémoire. Aucune exception ne remonte : l'erreur est dite en texte.
 */
export async function coffreTool(cx: CoffreCx, e: CoffreAppel): Promise<string> {
  const action = ACTIONS.get(String(e?.action ?? ''))
  if (!action) return 'revo-flow coffre : action inconnue ; chercher (requete), lire (note, partie) ou noter.'
  try {
    return await action(cx, e)
  } catch (err) {
    cx.avale('coffre.outil')(err)
    return `revo-flow coffre : ${errText(err)}`
  }
}

/** Les outils dont les appels ne comptent pas dans la trajectoire des papercuts : ceux du cache et du coffre. */
export const horsTrajectoire = (tool: string): boolean => tool === CACHE_TOOL || tool === COFFRE_TOOL

// ── US 8 : doctor ────────────────────────────────────────────────────────

/** Un coffre lisible : ses notes si l'index est en mémoire, sinon pas encore indexé ; illisible : pourquoi. */
async function etatCoffre(cx: CoffreCx, racine: string): Promise<CoffreDoctor> {
  try {
    await verifieDossier(cx, racine)
  } catch (err) {
    return { nom: nomDe(racine), raison: errText(err) }
  }
  const memo = cx.coffre.index.get(racine)
  return memo ? { nom: nomDe(racine), notes: memo.index.notes.length, tronque: memo.index.tronque } : { nom: nomDe(racine) }
}

/**
 * Les coffres pour /revo-flow doctor : les chemins refusés et pourquoi, puis chaque coffre, ses notes tirées de l'index gardé en
 * mémoire (aucun parcours du disque : un stat par coffre) ou la raison d'un coffre illisible. Sans coffre : [] sans disque.
 */
export async function coffreDoctor(cx: CoffreCx): Promise<CoffreDoctor[]> {
  if (!coffreActif(cx.opts.coffre)) return []
  const r = resoudreCoffres(cx.opts.coffre.chemins, await cx.io.home().catch(() => undefined))
  const refuses = r.refuses.map(x => ({ nom: nomDe(x.chemin), raison: x.raison }))
  return [...refuses, ...(await Promise.all(r.ok.map(racine => etatCoffre(cx, racine))))]
}
