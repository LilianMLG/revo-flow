// Le coffre Obsidian du mainteneur (v3.9) : réglages, lecture d'une note, index en mémoire et recherche.
// Module PUR : des textes en entrée, des valeurs en sortie ; aucun accès disque, aucun $, rien ne lève.
// Le parcours du disque est dans hooks/flux/coffre-io.ts ; sans chemin de coffre, rien de ceci n'est appelé.
import type { CoffreHit, CoffreIndex, CoffreNote, CoffreOptions, CoffreRecherche } from '../types/coffre'
import { SUM_MAX, clipSum, terms } from './cache/graph'
import { normalizePath } from './cache/store'

/** Au plus ce nombre de notes dans l'index. */
export const COFFRE_NOTES_MAX = 3000
/** Une note plus grosse n'est pas lue. */
export const COFFRE_NOTE_OCTETS_MAX = 256 * 1024
/** Le parcours du coffre est coupé au bout de ce temps (ms). */
export const COFFRE_PARCOURS_MS = 2000

const DOSSIER_DEFAUT = 'revo-flow/Flows'
/** Les notes servies au plus par recherche. */
const HITS_MAX = 6
/** Une note sort à partir de cette part du meilleur score. */
const SEUIL = 0.35
/** Le gain d'un voisin d'une des meilleures notes, en part du score de celle-ci. */
const SAUT = 0.3
/** Les notes dont les liens comptent pour le saut. */
const SAUT_TETES = 3
/** À partir de ce nombre de rétroliens, une note est un hub. */
const HUB_RETROLIENS = 8
/** On n'indexe que le début du corps : un très long texte ne dilue pas le score et ne coûte pas cher à chaque recherche. */
const CORPS_TERMES_MAX = 20000
const LIGNES_CONVENTION = 3
const LIGNE_MAX = 200
/** Les dossiers qu'on ne lit jamais, à n'importe quelle profondeur. */
const TOUJOURS_EXCLUS = new Set(['.obsidian', '.trash', '.git', 'node_modules'])
const NOMS_CONVENTIONS = new Set(['_conventions', 'conventions', 'guide'])

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const uniq = (l: string[]): string[] => [...new Set(l)]
/** La forme de comparaison d'un nom ou d'un dossier : sans accents (NFC ou NFD d'un disque macOS), sans casse. */
const cle = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
const cleTermes = (s: string): string => terms(s).join(' ')
/** Une propriété à ajouter à un objet seulement si ok. */
const si = (ok: unknown, v: object): object => (ok ? v : {})

// ── US 1 : les réglages ──────────────────────────────────────────────────

/** Une liste saisie sur une ligne : coupée sur « ; » (pas « : », les lettres de lecteur Windows en ont), rognée, sans vides ni doublons. */
function decoupe(v: unknown): string[] {
  if (typeof v !== 'string') return []
  return uniq(v.split(';').map(s => s.trim()).filter(s => s !== ''))
}

const VRAI = new Set(['true', 'oui', 'yes', '1', 'on'])
const FAUX = new Set(['false', 'non', 'no', '0', 'off'])

/** Un booléen que l'hôte peut rendre en texte ; autre chose ou vide : la valeur par défaut. */
function booleen(v: unknown, defaut: boolean): boolean {
  if (typeof v === 'boolean') return v
  const t = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return FAUX.has(t) ? false : VRAI.has(t) ? true : defaut
}

const sortDuCoffre = (d: string): boolean => d.startsWith('/') || /^[A-Za-z]:/.test(d) || d.split('/').includes('..')

/** Le dossier d'écriture : relatif au coffre, sans « .. » ; vide, absolu ou qui en sort : le dossier par défaut. */
function dossierSur(v: unknown): string {
  const d = typeof v === 'string' ? normalizePath(v.trim()) : ''
  return d === '' || sortDuCoffre(d) ? DOSSIER_DEFAUT : d
}

/**
 * Les options du coffre dans celles du plugin : coffre (chemins séparés par « ; »), coffreEcriture (oui par défaut), coffreDossier
 * (revo-flow/Flows), coffreExclus (« ; »). Option absente ou vide : aucun chemin, donc aucune intégration. Elle ne connaît pas
 * le dossier personnel : « ~/ » est développé par resoudreCoffres.
 */
export function coffreOptions(o: Record<string, unknown>): CoffreOptions {
  const opts = o && typeof o === 'object' ? o : {}
  return { chemins: decoupe(opts.coffre), ecriture: booleen(opts.coffreEcriture, true), dossier: dossierSur(opts.coffreDossier), exclus: decoupe(opts.coffreExclus) }
}

/** « ~ », « ~/x » et « ~\x » : le dossier personnel ; undefined s'il est inconnu. Tout autre chemin est rendu tel quel. */
function developpe(chemin: string, home: string | undefined): string | undefined {
  if (!/^~(?:[\\/]|$)/.test(chemin)) return chemin
  if (!home) return undefined
  return home.replace(/[\\/]+$/, '') + chemin.slice(1)
}

/** Le chemin normalisé (« / », sans barre finale) ; un chemin UNC garde ses deux barres de tête. */
function normalise(chemin: string): string {
  const unc = /^[\\/]{2}[^\\/]/.test(chemin)
  const n = normalizePath(chemin.trim())
  return unc ? '/' + n : n
}

/** La racine d'un disque : « / », « C: », « C:/ », ou la racine d'un partage UNC (« //serveur », « //serveur/partage »). */
const estRacine = (n: string): boolean => /^(?:[A-Za-z]:\/?|\/)$/.test(n) || /^\/\/[^/]+(?:\/[^/]+)?$/.test(n)
const estAbsolu = (n: string): boolean => n.startsWith('/') || /^[A-Za-z]:\//.test(n)

/** Le chemin est le dossier personnel (sans casse sous Windows, où la lettre de lecteur le dit). */
function estHome(n: string, home: string | undefined): boolean {
  if (!home) return false
  const h = normalise(home)
  return /^[A-Za-z]:/.test(h) ? n.toLowerCase() === h.toLowerCase() : n === h
}

/** Pourquoi un chemin est refusé : le parcours lirait tout (disque, dossier personnel) ou dépendrait du dossier courant. */
function raisonRefus(n: string, home: string | undefined): string | undefined {
  if (estRacine(n)) return 'racine du disque : le parcours lirait tout'
  if (estHome(n, home)) return 'dossier personnel : le parcours lirait tout'
  if (!estAbsolu(n)) return 'chemin non absolu'
  return undefined
}

function resoudreUn(brut: string, home: string | undefined): { chemin: string; raison?: string } {
  const dev = developpe(brut.trim(), home)
  if (dev === undefined) return { chemin: brut, raison: 'dossier personnel inconnu : « ~ » ne peut pas être développé' }
  const n = normalise(dev)
  const raison = raisonRefus(n, home)
  return raison ? { chemin: brut, raison } : { chemin: n }
}

/**
 * Les coffres utilisables : « ~/ » et « ~\ » développés avec home, chemins normalisés (« / », sans barre finale), sans doublon.
 * Sont refusés, avec la raison : le dossier personnel, la racine d'un disque (« / », « C:/ », partage UNC), un chemin non absolu.
 */
export function resoudreCoffres(chemins: string[], home: string | undefined): { ok: string[]; refuses: { chemin: string; raison: string }[] } {
  const ok: string[] = []
  const refuses: { chemin: string; raison: string }[] = []
  for (const brut of Array.isArray(chemins) ? chemins : []) {
    const r = resoudreUn(String(brut), home)
    if (r.raison) refuses.push({ chemin: r.chemin, raison: r.raison })
    else if (!ok.includes(r.chemin)) ok.push(r.chemin)
  }
  return { ok, refuses }
}

// ── US 2 : exclusions ────────────────────────────────────────────────────

const segments = (p: string): string[] =>
  normalizePath(String(p ?? ''))
    .normalize('NFC')
    .toLowerCase()
    .split('/')
    .filter(s => s !== '' && s !== '.')

/** Le dossier (ou fichier) ouvre le chemin, segment par segment. */
const commence = (chemin: string[], prefixe: string[]): boolean => prefixe.length > 0 && prefixe.length <= chemin.length && prefixe.every((s, i) => chemin[i] === s)

/**
 * Un chemin relatif au coffre est-il exclu de la lecture : .obsidian, .trash, .git, node_modules à n'importe quelle profondeur,
 * le dossier des modèles et les exclus du réglage (dossiers ou notes, relatifs au coffre). Sans casse, par segment : « Archives »
 * n'exclut pas « Archives 2020 ».
 */
export function estExclu(cheminRelatif: string, exclus: string[], modeles?: string): boolean {
  const seg = segments(cheminRelatif)
  if (seg.some(s => TOUJOURS_EXCLUS.has(s))) return true
  return [modeles ?? '', ...(Array.isArray(exclus) ? exclus : [])].some(e => commence(seg, segments(e)))
}

const lisJson = (t: string): unknown => {
  try {
    return JSON.parse(t)
  } catch {
    return undefined
  }
}

/** Le dossier des modèles d'Obsidian : la clé « folder » de .obsidian/templates.json ; undefined si absent, vide ou illisible. */
export function dossierModeles(templatesJson: string | undefined): string | undefined {
  const o = (typeof templatesJson === 'string' ? lisJson(templatesJson) : undefined) as { folder?: unknown } | null | undefined
  const d = typeof o?.folder === 'string' ? normalizePath(o.folder.trim()) : ''
  return /^\.?$/.test(d) ? undefined : d
}

// ── US 2 : lire une note ─────────────────────────────────────────────────

type Front = Map<string, string | string[]>

/** Le frontmatter « --- … --- » (texte brut) et le corps, fins de ligne en « \n » ; sans frontmatter fermé, tout est corps. */
function coupeFront(texte: string): { brut: string; corps: string } {
  const lignes = (texte.charCodeAt(0) === 0xfeff ? texte.slice(1) : texte).split(/\r?\n/)
  const fin = lignes[0]?.trim() === '---' ? lignes.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(l)) : -1
  if (fin < 0) return { brut: '', corps: lignes.join('\n') }
  return { brut: lignes.slice(1, fin).join('\n'), corps: lignes.slice(fin + 1).join('\n') }
}

const unquote = (s: string): string => {
  const t = s.trim()
  return /^(["']).*\1$/.test(t) ? t.slice(1, -1) : t
}

/** La valeur d'une clé : liste « - x », liste « [a, b] », texte (replié si « > » ou « | »), sinon scalaire. */
function valeur(inline: string, suite: string[]): string | string[] {
  const items = suite.filter(l => /^\s*-(?:\s|$)/.test(l)).map(l => unquote(l.replace(/^\s*-\s?/, '')))
  if (items.length > 0) return items.filter(s => s !== '')
  if (/^\[.*\]$/.test(inline)) return inline.slice(1, -1).split(',').map(s => unquote(s)).filter(s => s !== '')
  if (inline === '' || /^[>|][+-]?$/.test(inline)) return suite.map(l => l.trim()).join(' ').trim()
  return unquote(inline)
}

/** Les clés du frontmatter, en minuscules. Parse minimal, pas du YAML : scalaires, listes « [a, b] » et « - x ». */
function parseFront(brut: string): Front {
  const res: Front = new Map()
  const lignes = brut.split('\n')
  for (let i = 0; i < lignes.length; i++) {
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(lignes[i]!)
    if (!m) continue
    const suite: string[] = []
    while (i + 1 < lignes.length && /^(?:\s+\S|-(?:\s|$))/.test(lignes[i + 1]!)) suite.push(lignes[++i]!)
    res.set(m[1]!.toLowerCase(), valeur(m[2]!.trim(), suite))
  }
  return res
}

/** Une valeur de frontmatter en liste : une liste telle quelle, un texte coupé sur sep ; sans vides. */
function enListe(v: string | string[] | undefined, sep: RegExp): string[] {
  const l = typeof v === 'string' ? v.split(sep) : (v ?? [])
  return l.map(s => s.trim()).filter(s => s !== '')
}

/** Une valeur de frontmatter en texte (le premier élément d'une liste) ; undefined si vide. */
const scalaire = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)?.trim() || undefined

const FENCE = /^\s{0,3}(`{3,}|~{3,})/

/** L'état d'un bloc de code clôturé après une ligne : la clôture ouverte, et si la ligne est du texte (hors code). */
function etatCode(fence: string | undefined, ligne: string): { fence: string | undefined; texte: boolean } {
  const c = FENCE.exec(ligne)?.[1]?.[0]
  if (c === undefined) return { fence, texte: fence === undefined }
  if (fence === undefined) return { fence: c, texte: false }
  return { fence: c === fence ? undefined : fence, texte: false }
}

/** Le corps sans blocs de code ni code en ligne : ni lien, ni #tag, ni titre ne s'y lisent. */
function sansCode(corps: string): string {
  const out: string[] = []
  let fence: string | undefined
  for (const l of corps.split('\n')) {
    const e = etatCode(fence, l)
    fence = e.fence
    if (e.texte) out.push(l.replace(/`[^`\n]*`/g, ''))
  }
  return out.join('\n')
}

const WIKI = /!?\[\[([^\]\n|#^]*)[^\]\n]*\]\]/g

/** « Dossier/Nom », « Nom.md », « Nom\ » (barre d'un tableau) : le nom seul, comme Obsidian résout un lien. */
const nomCible = (s: string): string => (s.replace(/\\+$/, '').trim().split(/[\\/]/).pop() ?? '').replace(/\.md$/i, '').trim()

/**
 * Les noms cibles des liens wiki : [[Nom]], [[Nom|texte affiché]], [[Nom#Titre]], [[Nom#Titre|texte]], ![[Nom]] ; un chemin donne son
 * dernier segment. Dans l'ordre, sans doublon (sans casse) ; un lien vers le titre de la note même ([[#Titre]]) n'est pas gardé.
 */
export function wikiLinks(texte: string): string[] {
  const vus = new Map<string, string>()
  for (const m of String(texte ?? '').matchAll(WIKI)) {
    const nom = nomCible(m[1]!)
    if (nom && !vus.has(cle(nom))) vus.set(cle(nom), nom)
  }
  return [...vus.values()]
}

const TAG = /(?:^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu

/** Les #tags du corps (sans code, sans les titres markdown « # Titre »). */
function tagsCorps(sc: string): string[] {
  const texte = sc.split('\n').filter(l => !/^\s{0,3}#{1,6}(?:\s|$)/.test(l)).join('\n')
  return uniq([...texte.matchAll(TAG)].map(m => m[1]!))
}

/** Les titres markdown du corps, sans les « # » ni les « # » de fermeture. */
function titresDe(sc: string): string[] {
  return sc
    .split('\n')
    .map(l => /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(l)?.[1])
    .filter((t): t is string => !!t)
}

/** Une ligne qui ne dit rien de la note : titre, tableau, filet, intégration, callout, commentaire, balise. */
const NON_UTILE = /^(?:#|\||!\[\[|---|\*\*\*|___|>\s*\[!|\[!|%%|<)/
const utile = (t: string): boolean => t !== '' && !NON_UTILE.test(t)

/** Le texte d'une ligne de corps sans sa mise en forme : liens wiki et markdown réduits à leur texte, marqueurs de liste, de citation et d'emphase retirés. */
const nettoie = (t: string): string =>
  t
    .replace(/!?\[\[[^\]|#]*(?:#[^\]|]*)?\|([^\]]*)\]\]/g, (_m, t: string) => t)
    .replace(/!?\[\[([^\]|#]*)(?:#[^\]]*)?\]\]/g, (_m, t: string) => t)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, (_m, t: string) => t)
    .replace(/^(?:>\s*|[-*+]\s+|\d+[.)]\s+)+/, '')
    .replace(/\*{1,3}|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** Le premier paragraphe utile du texte, ses lignes jointes par une espace. */
function premierPara(sc: string): string {
  const para: string[] = []
  for (const l of sc.split('\n')) {
    const t = l.trim()
    if (utile(t)) para.push(t)
    else if (para.length > 0) break
  }
  return para.join(' ')
}

const premierePhrase = (t: string): string => /^.+?[.!?…](?=\s|$)/.exec(t)?.[0] ?? t

/** Le résumé d'une note, SUM_MAX (120) caractères au plus : sa description, sinon la première phrase de son corps. */
export function noteSummary(description: string | undefined, corps: string): string {
  const d = (description ?? '').replace(/\s+/g, ' ').trim()
  if (d) return clipSum(d, SUM_MAX)
  return clipSum(premierePhrase(nettoie(premierPara(sansCode(String(corps ?? ''))))), SUM_MAX)
}

const estPrive = (tag: string): boolean => /^prive(?:\/|$)/.test(cle(tag))
/** La valeur de « revo-flow: » en minuscules : non, toujours ; vide sinon. */
const reglage = (front: Front): string => scalaire(front.get('revo-flow'))?.toLowerCase() ?? ''
const aliasesDe = (front: Front): string[] => uniq(enListe(front.get('aliases') ?? front.get('alias'), /,/))

/** Note exclue de la lecture : « revo-flow: non » dans le frontmatter ou tag « prive ». */
const estSecrete = (front: Front, tags: string[]): boolean => FAUX.has(reglage(front)) || tags.some(estPrive)

const nomDeFichier = (chemin: string): string => (normalizePath(chemin).split('/').pop() ?? '').replace(/\.md$/i, '')

/**
 * Une note du coffre : undefined si « revo-flow: non » ou tag « prive ». Nom (fichier sans .md), aliases, tags (frontmatter et #tags du
 * corps hors code et titres), type, résumé, titres, liens wiki (frontmatter et corps), corps sans frontmatter ; « revo-flow: toujours »
 * l'épingle. Le chemin est relatif au coffre.
 */
export function parseNote(chemin: string, texte: string): CoffreNote | undefined {
  const { brut, corps } = coupeFront(String(texte ?? ''))
  const front = parseFront(brut)
  const sc = sansCode(corps)
  const tags = uniq([...enListe(front.get('tags'), /[,\s]+/).map(t => t.replace(/^#/, '')), ...tagsCorps(sc)])
  if (estSecrete(front, tags)) return undefined
  const type = scalaire(front.get('type'))
  return {
    chemin: normalizePath(chemin),
    nom: nomDeFichier(chemin),
    aliases: aliasesDe(front),
    tags,
    ...si(type, { type }),
    resume: noteSummary(scalaire(front.get('description')), corps),
    titres: titresDe(sc),
    liens: wikiLinks(brut + '\n' + sc),
    corps: corps.trim(),
    ...si(reglage(front) === 'toujours', { epingle: 'toujours' }),
  }
}

// ── US 2 : l'index ───────────────────────────────────────────────────────

/** Note un lien : source lie cible, si le lien se résout et n'est pas vers la note même. */
function lie(res: Map<string, Set<string>>, cible: string | undefined, source: string): void {
  if (cible === undefined || cible === source) return
  const sources = res.get(cible) ?? new Set<string>()
  res.set(cible, sources.add(source))
}

/** Nom → les noms des notes qui la lient : seuls les liens qui se résolvent dans le coffre (sans casse). */
function retroliensDe(notes: CoffreNote[]): Record<string, string[]> {
  const parNom = new Map<string, string>(notes.map(n => [cle(n.nom), n.nom] as [string, string]))
  const res = new Map<string, Set<string>>()
  for (const n of notes) for (const l of n.liens) lie(res, parNom.get(cle(l)), n.nom)
  return Object.fromEntries([...res].map(([nom, sources]) => [nom, [...sources]]))
}

/**
 * L'index d'un coffre : les notes (COFFRE_NOTES_MAX au plus, tronque est alors vrai) et les rétroliens. Les exclusions se font avant :
 * estExclu au parcours, parseNote pour « revo-flow: non » et le tag « prive ».
 */
export function buildCoffreIndex(coffre: string, racine: string, notes: CoffreNote[], tronque: boolean): CoffreIndex {
  const l = Array.isArray(notes) ? notes : []
  const gardees = l.slice(0, COFFRE_NOTES_MAX)
  return { coffre, racine, notes: gardees, retroliens: retroliensDe(gardees), tronque: Boolean(tronque) || l.length > COFFRE_NOTES_MAX }
}

/** Les notes qui lient celle-ci (rien si elle n'en a pas, même pour un nom comme « constructor »). */
const retros = (index: CoffreIndex, nom: string): string[] => (Object.prototype.hasOwnProperty.call(index.retroliens, nom) ? index.retroliens[nom]! : [])

// ── US 3 : la recherche ──────────────────────────────────────────────────

const K1 = 1.2
const B = 0.75

type Doc = { tf: Map<string, number>; len: number; nom: Set<string>; alias: Set<string>; tags: Set<string>; titres: Set<string> }
type Prep = { docs: Doc[]; df: Map<string, number>; avg: number; voisins: number[][]; hub: boolean[]; conv: boolean[] }
const prepCache = new WeakMap<CoffreIndex, Prep>()

/** Ajoute à tf les termes, chacun pour poids. */
function cumule(tf: Map<string, number>, termes: string[], poids: number): void {
  for (const t of termes) tf.set(t, (tf.get(t) ?? 0) + poids)
}

/** Les termes pondérés d'une note : nom ×4, alias ×3, tags ×2, titres ×1,5, corps ×1. */
function docDe(n: CoffreNote): Doc {
  const nom = terms(n.nom)
  const alias = n.aliases.flatMap(a => terms(a))
  const tags = n.tags.flatMap(t => terms(t))
  const titres = n.titres.flatMap(t => terms(t))
  const tf = new Map<string, number>()
  cumule(tf, nom, 4)
  cumule(tf, alias, 3)
  cumule(tf, tags, 2)
  cumule(tf, titres, 1.5)
  cumule(tf, terms(n.corps.slice(0, CORPS_TERMES_MAX)), 1)
  return { tf, len: [...tf.values()].reduce((a, b) => a + b, 0), nom: new Set(nom), alias: new Set(alias), tags: new Set(tags), titres: new Set(titres) }
}

/** Pour chaque terme, le nombre de notes qui le portent. */
function frequences(docs: Doc[]): Map<string, number> {
  const df = new Map<string, number>()
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1)
  return df
}

/** Les voisins de chaque note, par position : ses liens sortants et ses rétroliens qui se résolvent dans le coffre. */
function voisinsDe(index: CoffreIndex): number[][] {
  const parNom = new Map<string, number[]>()
  index.notes.forEach((n, i) => parNom.set(cle(n.nom), [...(parNom.get(cle(n.nom)) ?? []), i]))
  return index.notes.map((n, i) => [...new Set([...n.liens, ...retros(index, n.nom)].flatMap(x => parNom.get(cle(x)) ?? []))].filter(j => j !== i))
}

/** Une note de conventions : « _Conventions », « Conventions » ou « Guide », ou de type « conventions ». */
const estConvention = (n: CoffreNote): boolean => NOMS_CONVENTIONS.has(cle(n.nom)) || cle(n.type ?? '') === 'conventions'
/** Un hub : « Accueil », de type « hub », ou lié par 8 notes ou plus. */
const estHub = (n: CoffreNote, retroliens: number): boolean => cle(n.nom) === 'accueil' || cle(n.type ?? '') === 'hub' || retroliens >= HUB_RETROLIENS

/** Ce qui ne dépend pas de la demande : les termes de chaque note, les voisins, les hubs et les conventions. Gardé par index. */
function prepare(index: CoffreIndex): Prep {
  const deja = prepCache.get(index)
  if (deja) return deja
  const docs = index.notes.map(docDe)
  const total = docs.reduce((a, d) => a + d.len, 0)
  const p: Prep = {
    docs,
    df: frequences(docs),
    avg: Math.max(1, total / Math.max(1, docs.length)),
    voisins: voisinsDe(index),
    hub: index.notes.map(n => estHub(n, retros(index, n.nom).length)),
    conv: index.notes.map(n => estConvention(n)),
  }
  prepCache.set(index, p)
  return p
}

/** BM25 d'une note pour les termes de la demande (tf pondéré par champ, longueur pondérée). */
function bm25(p: Prep, d: Doc, q: string[]): number {
  let s = 0
  for (const t of q) {
    const f = d.tf.get(t)
    if (f === undefined) continue
    const df = p.df.get(t)!
    const idf = Math.log(1 + (p.docs.length - df + 0.5) / (df + 0.5))
    s += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.len) / p.avg))
  }
  return s
}

type Projet = { nom: string; aliases?: string[] }

/** Les notes qui portent le nom ou un alias du projet. */
function notesProjet(notes: CoffreNote[], projet?: Projet): number[] {
  const cles = new Set([projet?.nom ?? '', ...(projet?.aliases ?? [])].map(s => cleTermes(String(s))).filter(k => k !== ''))
  if (cles.size === 0) return []
  return notes.flatMap((n, i) => ([n.nom, ...n.aliases].some(s => cles.has(cleTermes(s))) ? [i] : []))
}

/** Une note du projet double, ses voisins aussi. */
function doubler(base: number[], proj: number[], voisins: number[][]): void {
  const cibles = new Set(proj.flatMap(i => [i, ...voisins[i]!]))
  for (const i of cibles) base[i] = base[i]! * 2
}

/** Les positions des n notes de plus gros score (non nul) parmi ids ; à égalité, l'ordre des chemins. */
function meilleurs(ids: number[], score: number[], notes: CoffreNote[], n: number): number[] {
  const tri = ids.filter(i => score[i]! > 0).sort((a, b) => score[b]! - score[a]! || cmp(notes[a]!.chemin, notes[b]!.chemin))
  return tri.slice(0, n)
}

/** Le saut de liens : chaque voisin d'une des meilleures notes gagne SAUT × son score ; depuis = la note qui lui a apporté le plus. */
function sauts(base: number[], voisins: number[][], tetes: number[]): { gain: number[]; depuis: (number | undefined)[] } {
  const gain = base.map(() => 0)
  const apport: number[] = []
  const depuis: (number | undefined)[] = []
  for (const t of tetes) {
    for (const j of voisins[t]!) {
      const g = SAUT * base[t]!
      gain[j] = gain[j]! + g
      if (g > (apport[j] ?? 0)) [apport[j], depuis[j]] = [g, t]
    }
  }
  return { gain, depuis }
}

/** Les scores d'une demande : directs (base, projet doublé), voisins (gain, depuis) et total. */
type Calcul = { q: string[]; base: number[]; score: number[]; depuis: (number | undefined)[]; proj: number[] }

function calcule(p: Prep, notes: CoffreNote[], demande: string, projet?: Projet): Calcul {
  const q = uniq(terms(String(demande ?? '')))
  const base = p.docs.map(d => bm25(p, d, q))
  const proj = notesProjet(notes, projet)
  doubler(base, proj, p.voisins)
  const { gain, depuis } = sauts(base, p.voisins, meilleurs(notes.map((_, i) => i), base, notes, SAUT_TETES))
  return { q, base, score: base.map((s, i) => s + gain[i]!), depuis, proj }
}

/** Le premier champ de la note où se trouve un terme de la demande ; à défaut, son contenu. */
function champTouche(d: Doc, q: string[]): string {
  const champs = [['nom', 'nom'], ['alias', 'alias'], ['tags', 'tag'], ['titres', 'titre']] as const
  const c = champs.find(([k]) => q.some(t => d[k].has(t)))
  return c ? c[1] : 'contenu'
}

const nomDe = (notes: CoffreNote[], j: number | undefined): string => notes[j ?? -1]?.nom ?? ''

/** Pourquoi une note sort : épinglée, lien depuis la note qui l'a fait remonter (aucun mot en commun), projet, ou le champ qui porte le mot. */
function raisonDe(p: Prep, notes: CoffreNote[], c: Calcul, i: number): string {
  if (notes[i]!.epingle === 'toujours') return 'épinglée'
  if (c.base[i]! <= 0) return 'lien depuis ' + nomDe(notes, c.depuis[i])
  return c.proj.includes(i) ? 'projet' : champTouche(p.docs[i]!, c.q)
}

/**
 * Les positions servies : les épinglées (sauf conventions), puis les mieux notées au-dessus du seuil, ni hubs ni conventions, max au total.
 * Un voisin qui a reçu le bonus de saut d'une des meilleures notes (depuis défini) échappe au seuil : le lien le justifie.
 */
function choisis(p: Prep, notes: CoffreNote[], score: number[], depuis: (number | undefined)[], max: number): number[] {
  const tous = notes.map((_, i) => i).filter(i => !p.conv[i])
  const epingles = tous.filter(i => notes[i]!.epingle === 'toujours')
  const libres = tous.filter(i => !p.hub[i] && notes[i]!.epingle !== 'toujours')
  const tete = meilleurs(libres, score, notes, libres.length)
  const seuil = SEUIL * (score[tete[0] ?? -1] ?? 0)
  return [...epingles, ...tete.filter(i => score[i]! >= seuil || depuis[i] !== undefined).slice(0, Math.max(0, max - epingles.length))]
}

/** Les trois premières lignes utiles du corps de chaque note de conventions (dans l'ordre des chemins). */
function conventionsDe(p: Prep, notes: CoffreNote[]): string[] {
  return notes
    .filter((_, i) => p.conv[i])
    .sort((a, b) => cmp(a.chemin, b.chemin))
    .flatMap(n =>
      sansCode(n.corps)
        .split('\n')
        .map(l => l.trim())
        .filter(utile)
        .slice(0, LIGNES_CONVENTION)
        .map(l => clipSum(l, LIGNE_MAX)),
    )
}

const parScore = (a: CoffreHit, b: CoffreHit): number => b.score - a.score || cmp(a.note.chemin, b.note.chemin)

/**
 * Cherche dans l'index : BM25 sur les termes de la demande (terms : sans accents ni pluriels), poids nom ×4, alias ×3, tags ×2,
 * titres ×1,5, corps ×1 ; une note du projet (nom ou alias) double, ses voisins aussi ; les voisins (liens sortants et rétroliens) des 3
 * meilleures notes gagnent 0,3 × leur score et échappent au seuil ; seuil 35 % du meilleur parmi les autres notes servables ; max notes au plus, épinglées comprises.
 * Les épinglées (« revo-flow: toujours ») sont toujours servies. Les hubs (Accueil, type hub, 8 rétroliens) ne le sont jamais mais comptent
 * pour le saut. Les conventions ne sont jamais dans hits : leurs trois premières lignes utiles vont dans conventions.
 */
export function searchCoffre(index: CoffreIndex, demande: string, projet?: Projet, max: number = HITS_MAX): CoffreRecherche {
  const p = prepare(index)
  const c = calcule(p, index.notes, demande, projet)
  const m = Number.isFinite(max) ? Math.floor(max) : HITS_MAX
  const hits = choisis(p, index.notes, c.score, c.depuis, m).map(i => ({ note: index.notes[i]!, score: c.score[i]!, raison: raisonDe(p, index.notes, c, i) }))
  return { hits: hits.sort(parScore), conventions: conventionsDe(p, index.notes) }
}
