// Le coffre Obsidian du mainteneur (v3.9), côté entrées-sorties : le parcours borné du disque, l'index gardé en mémoire.
// Pas de `$` ici : register.tsx passe un CoffreCx (fluxCx) et garde l'état (CoffreEtat, créé par creeCoffreEtat). Sans chemin de coffre,
// rien de ceci ne touche le disque ni ne montre quoi que ce soit : revo-flow se comporte comme en 3.8.0.
import type { EngineInterface } from 'claude-code'

import type { CoffreIndex, CoffreNote, CoffreOptions } from '../../types/coffre'
import { COFFRE_NOTES_MAX, COFFRE_NOTE_OCTETS_MAX, COFFRE_PARCOURS_MS, buildCoffreIndex, dossierModeles, estExclu, parseNote, resoudreCoffres } from '../coffre'
import type { Avale } from '../erreurs'
import { normalizePath, type Io } from '../cache/store'

type $ = EngineInterface

/** Les notes lues en parallèle, par lot. */
const LOT = 20

/** L'index d'un coffre gardé en mémoire, avec ce qui dit qu'il est encore juste. */
type Memo = { signature: string; index: CoffreIndex }

/** Ce que le coffre garde entre deux appels, tenu par register.tsx : les index par racine, et le toast d'erreur déjà montré. */
export type CoffreEtat = { index: Map<string, Memo>; toastMontre: boolean }

export const creeCoffreEtat = (): CoffreEtat => ({ index: new Map(), toastMontre: false })

/** Ce que le coffre demande au moteur et à l'état de register.tsx ; les méthodes ne lèvent que comme $. */
export type CoffreCx = {
  coffre: CoffreEtat
  io: Io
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

/** Une note lue et analysée ; undefined si elle est illisible, trop grosse ou écartée (revo-flow: non, tag prive). */
async function lisNote(cx: CoffreCx, racine: string, f: Fichier): Promise<CoffreNote | undefined> {
  const texte = await cx.io.fs.read(`${racine}/${f.rel}`).catch(cx.avale('coffre.lecture'))
  return typeof texte === 'string' && texte.length <= COFFRE_NOTE_OCTETS_MAX ? parseNote(f.rel, texte) : undefined
}

/** Les notes des fichiers, lues par lots ; la lecture s'arrête à l'échéance (coupe devient vrai). */
async function lisNotes(cx: CoffreCx, racine: string, fichiers: Fichier[], echeance: number): Promise<{ notes: CoffreNote[]; coupe: boolean }> {
  const notes: CoffreNote[] = []
  for (let i = 0; i < fichiers.length; i += LOT) {
    if ((await cx.io.now()) > echeance) return { notes, coupe: true }
    const lot = await Promise.all(fichiers.slice(i, i + LOT).map(f => lisNote(cx, racine, f)))
    for (const n of lot) if (n) notes.push(n)
  }
  return { notes, coupe: false }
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
  const memo = cx.coffre.index.get(racine)
  if (!p.coupe && memo?.signature === signature) return memo.index
  const lues = await lisNotes(cx, racine, p.fichiers, echeance)
  const coupe = p.coupe || lues.coupe
  const index = buildCoffreIndex(nomDe(racine), racine, lues.notes, p.tronque || coupe)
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
