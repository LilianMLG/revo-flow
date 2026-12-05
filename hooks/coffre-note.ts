// La note de flow écrite dans le coffre (v3.9, US 7) : rendu au « Modèle de note de flow », nom du fichier, liens, hub « Flows revo-flow ».
// Module PUR : des valeurs en entrée, des textes en sortie ; aucun accès disque, aucun $, rien ne lève. L'écriture est dans hooks/flux/coffre-note-io.ts.
import type { CoffreIndex } from '../types/coffre'
import { masqueSecrets } from './secrets'

/** Le nom de la note d'index des flows, dans le dossier des notes de flow. */
export const HUB_FLOWS = 'Flows revo-flow'
/** Au plus ce nombre de fichiers listés ; les autres sont comptés. */
export const FICHIERS_MAX = 30
const TITRE_MAX = 100
const ITEM_MAX = 400

/** Ce que l'orchestrateur DÉCLARE avec « coffre noter » : rien de tout cela n'est vérifié par revo-flow. */
export type NoteFlowDeclare = {
  /** Une ou deux phrases : ce qui a changé et pourquoi. */
  resume?: string
  fait?: string[]
  /** « décision : pourquoi (ce qui a été écarté) ». */
  decisions?: string[]
  /** « piège : comment l'éviter ». */
  pieges?: string[]
  /** Des noms de notes du coffre à lier ; ceux qui ne s'y résolvent pas restent en texte. */
  liens?: string[]
}

/** Ce que revo-flow CALCULE lui-même et ce qu'il sait du contexte ; declare absent : le filet (tag flow/auto), fait du seul calculé. */
export type NoteFlowEntree = {
  titre: string
  /** AAAA-MM-JJ. */
  date: string
  projet?: string
  branche?: string
  /** VerifJournal.etat (verifie, non-verifie, observe, off, erreur), ou sa vue (aveugle, rien) quand la porte verte n'a rien vu (v3.14) ; absent : sans porte. */
  porte?: string
  /** Les critères du plan et le verdict du vérificateur (ok, ko, non-verifiable ; absent : sans verdict). */
  criteres?: { id: string; verdict?: string }[]
  /** Déjà formatée : « 12 min ». */
  duree?: string
  /** Déjà formaté : « 0,84 € ». */
  cout?: string
  /** Les fichiers modifiés (git quand il répond, sinon les marques des outils), relatifs à la racine du dépôt. */
  fichiers?: string[]
  /** Ceux de `fichiers` que seul git a vus (commande shell, formateur) : marqués « hors outils ». */
  horsOutils?: string[]
  /** Une mention courte sous la liste : « liste des outils : git indisponible », ou les marqués écartés car identiques au départ. */
  fichiersMention?: string
  /** Les papercuts signalés pendant le flow, une ligne chacun. */
  papercuts?: string[]
  /** Les notes du coffre servies au brief ou lues par lire. */
  notesLues?: string[]
  /** Les fiches du cache apprises ou rafraîchies. */
  fiches?: string[]
  /** Le chemin du rapport de flow (frontmatter sources). */
  rapport?: string
  declare?: NoteFlowDeclare
}

const VERDICT_NOTE: Record<string, string> = { verifie: 'vérifié', 'non-verifie': 'non vérifié', erreur: 'non vérifié', observe: 'observé', aveugle: 'porte aveugle', rien: 'rien à vérifier' }
const PORTE_TEXTE: Record<string, string> = {
  vérifié: 'vérifié ✓',
  'non vérifié': 'non vérifié ✗',
  observé: 'observé (non bloquant)',
  'porte aveugle': 'non vérifié : porte aveugle',
  'rien à vérifier': 'rien à vérifier',
  'sans porte': 'sans porte',
}
const CRITERE_TEXTE: Record<string, string> = { ok: 'ok ✓', ko: 'ko ✗', 'non-verifiable': 'non vérifiable' }

const a = (o: Record<string, string>, k: string): string | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

/** Le verdict du frontmatter : vérifié, non vérifié (porte rouge ou en erreur), porte aveugle, rien à vérifier (v3.14), observé, sans porte (off ou absente). */
export function verdictNote(porte: string | undefined): string {
  return a(VERDICT_NOTE, String(porte ?? '')) ?? 'sans porte'
}

const cle = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
const uniq = (l: string[]): string[] => [...new Map(l.map(s => [cle(s), s] as [string, string])).values()]
const texte = (v: unknown): string => (typeof v === 'string' ? v : '')
/** Une ligne de note : sans bloc de code, sur une ligne, bornée. */
const ligne = (v: unknown): string => {
  const t = texte(v).replace(/`{3,}[\s\S]*?(?:`{3,}|$)/g, ' ').replace(/\s+/g, ' ').trim()
  return t.length > ITEM_MAX ? t.slice(0, ITEM_MAX - 1) + '…' : t
}
const lignes = (l: unknown): string[] => (Array.isArray(l) ? l.map(ligne).filter(s => s !== '') : [])
/** Un nom de note utilisable entre doubles crochets. */
const nomLien = (s: unknown): string => ligne(s).replace(/[[\]|#^]/g, '').trim()

// ── Les liens ────────────────────────────────────────────────────────────

type Annuaire = { noms: Map<string, string>; alias: Map<string, string> }

/** Nom ou alias (sans casse ni accents) → le nom de la note. */
function annuaire(index: CoffreIndex | undefined, presents: string[]): Annuaire {
  const notes = index && Array.isArray(index.notes) ? index.notes : []
  const noms = new Map<string, string>([...notes.map(n => n.nom), ...presents].map(n => [cle(n), n] as [string, string]))
  const alias = new Map<string, string>(notes.flatMap(n => (n.aliases ?? []).map(x => [cle(x), n.nom] as [string, string])))
  return { noms, alias }
}

/** La note visée par un nom : par son nom, sinon par un alias ; undefined si aucune. */
const vise = (an: Annuaire, nom: string): { nom: string; parAlias: boolean } | undefined => {
  const c = cle(nom)
  if (c === '') return undefined
  const parNom = an.noms.get(c)
  if (parNom !== undefined) return { nom: parNom, parAlias: false }
  const parAlias = an.alias.get(c)
  return parAlias === undefined ? undefined : { nom: parAlias, parAlias: true }
}

const WIKI = /(!?)\[\[([^\]\n|]*)(?:\|([^\]\n]*))?\]\]/g

/** « Dossier/Nom#Titre » : le nom seul, comme Obsidian résout un lien. */
const cibleDe = (s: string): string => (s.split('#')[0]!.split(/[\\/]/).pop() ?? '').replace(/\.md$/i, '').trim()
const titreDe = (s: string): string => (s.includes('#') ? '#' + s.split('#').slice(1).join('#') : '')

/** Un lien : gardé s'il se résout par nom ; par alias, il vise la note et affiche l'alias ; sinon son texte affiché, ou le nom visé. */
function resoudUn(an: Annuaire, m: string, embed: string, brut: string, affiche: string | undefined): string {
  const v = vise(an, cibleDe(brut))
  const vu = affiche?.trim() || cibleDe(brut) || brut.trim()
  if (v === undefined) return vu
  return v.parAlias ? embed + '[[' + v.nom + titreDe(brut) + '|' + vu + ']]' : m
}

/**
 * Le texte, chaque lien wiki ([[Nom]], [[Nom|texte]], [[Nom#Titre]], ![[Nom]]) gardé seulement s'il se résout dans l'index (nom de note,
 * sans casse ni accents) ou dans presents (les notes écrites en même temps, comme le hub) ; par un alias, il devient [[Nom|alias]] ;
 * sinon il devient son texte affiché.
 */
export function resoudreLiens(contenu: string, index: CoffreIndex | undefined, presents: string[] = []): string {
  const an = annuaire(index, Array.isArray(presents) ? presents : [])
  return texte(contenu).replace(WIKI, (m, embed: string, brut: string, affiche: string | undefined) => resoudUn(an, m, embed, brut, affiche))
}

// ── Le nom du fichier ────────────────────────────────────────────────────

/** Les caractères qu'Obsidian refuse dans un nom de fichier, et ceux que Windows refuse en plus. */
const INTERDITS = /[*"\\/<>:|?#^[\]\x00-\x1f]/g

/** Un titre de flow en nom de fichier : sans caractère interdit, sans secret, sans point ni espace aux bords, borné. */
function titreFichier(titre: unknown): string {
  const t = masqueSecrets(ligne(titre)).replace(INTERDITS, ' ').replace(/\s+/g, ' ').slice(0, TITRE_MAX)
  return t.replace(/^[\s.]+|[\s.]+$/g, '') || 'flow'
}

const baseDe = (n: unknown): string => cle((String(n ?? '').split(/[\\/]/).pop() ?? '').replace(/\.md$/i, ''))

/**
 * Le nom du fichier de la note : « AAAA-MM-JJ <titre>.md », sans « * " \ / < > : | ? # ^ [ ] », unique face à existants (noms ou chemins
 * de notes, avec ou sans .md, sans casse ni accents) par un suffixe « (2) », « (3) »… Jamais un nom déjà pris.
 */
export function nomNoteFlow(date: string, titre: string, existants: string[] = []): string {
  const pris = new Set((Array.isArray(existants) ? existants : []).map(baseDe))
  const base = (ligne(date).slice(0, 10).replace(INTERDITS, '-') + ' ' + titreFichier(titre)).trim()
  let nom = base
  for (let i = 2; pris.has(cle(nom)); i++) nom = base + ' (' + i + ')'
  return nom + '.md'
}

// ── Le rendu ─────────────────────────────────────────────────────────────

const YAML_SPECIAL = /[:#,[\]{}&*!|>'"%@`]|^[-?\s]|\s$/

/** Une valeur YAML sur une ligne, entre guillemets si elle en a besoin (aussi dans une liste « [a, b] »). */
const yaml = (v: unknown): string => {
  const t = ligne(v)
  return t === '' || YAML_SPECIAL.test(t) ? JSON.stringify(t) : t
}

const tagProjet = (p: unknown): string => ligne(p).replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_/-]/gu, '')
const si = (ok: unknown, l: string[]): string[] => (ok ? l : [])

function frontmatter(e: NoteFlowEntree): string[] {
  const notes = uniq(lignes(e.notesLues).map(nomLien).filter(n => n !== ''))
  const tags = ['revo-flow', 'flow', ...si(!e.declare, ['flow/auto']), ...si(tagProjet(e.projet), ['projet/' + tagProjet(e.projet)])]
  const opt = (k: string, v: unknown): string[] => si(ligne(v), [k + ': ' + yaml(v)])
  return [
    '---',
    'type: flow',
    'tags: [' + tags.join(', ') + ']',
    'maj: ' + yaml(ligne(e.date).slice(0, 10)),
    ...opt('projet', e.projet),
    ...opt('branche', e.branche),
    'verdict: ' + verdictNote(e.porte),
    ...opt('cout', e.cout),
    ...si(notes.length, ['notes-lues: [' + notes.map(yaml).join(', ') + ']']),
    ...si(ligne(e.rapport), ['sources:', '  - ' + yaml(e.rapport)]),
    '---',
  ]
}

/** Une section : son titre et ses points ; rien si elle est vide. */
const section = (titre: string, points: string[]): string[] => si(points.length, [titre, '', ...points.map(p => '- ' + p), ''])

/** « ### Fichiers modifiés » : la liste, puis la mention sur une ligne à part (pas un fichier de la liste) ; la mention seule garde le titre. */
function fichiersSection(e: NoteFlowEntree): string[] {
  const mention = ligne(e.fichiersMention)
  const liste = section('### Fichiers modifiés', fichiersListes(e.fichiers, e.horsOutils))
  if (!mention) return liste
  return [...(liste.length ? liste : ['### Fichiers modifiés', '']), '*' + mention + '*', '']
}

function fichiersListes(f: unknown, horsOutils: unknown): string[] {
  const hors = new Set(lignes(horsOutils))
  const l = [...new Set(lignes(f))].map(p => (hors.has(p) ? p + ' (hors outils)' : p))
  return [...l.slice(0, FICHIERS_MAX), ...si(l.length > FICHIERS_MAX, ['… et ' + (l.length - FICHIERS_MAX) + ' autres'])]
}

const critereTexte = (c: { id?: unknown; verdict?: unknown } | undefined): string => ligne(c?.id) + ' ' + (a(CRITERE_TEXTE, texte(c?.verdict)) ?? 'sans verdict')

/** Les notes du coffre servies au flow (brief, extraits, lire), en liens : ceux qui ne se résolvent pas deviendront du texte. */
const notesConstatees = (notes: unknown): string[] => {
  const n = uniq(lignes(notes).map(nomLien).filter(x => x !== ''))
  return si(n.length, ['Notes du coffre servies : ' + n.map(x => '[[' + x + ']]').join(', ')])
}

/** Ce que revo-flow a constaté lui-même : porte, critères, durée, coût, notes du coffre servies, rapport, fichiers modifiés, papercuts. */
function constate(e: NoteFlowEntree): string[] {
  const criteres = (Array.isArray(e.criteres) ? e.criteres : []).map(critereTexte)
  const points = [
    'Porte de vérification : ' + PORTE_TEXTE[verdictNote(e.porte)],
    ...si(criteres.length, ['Critères : ' + criteres.join(', ')]),
    ...si(ligne(e.duree), ['Durée : ' + ligne(e.duree)]),
    ...si(ligne(e.cout), ['Coût : ' + ligne(e.cout)]),
    ...notesConstatees(e.notesLues),
    ...si(ligne(e.rapport), ['Rapport du flow : `' + ligne(e.rapport).replace(/`/g, '') + '`']),
  ]
  return [...section('## Constaté par revo-flow', points), ...fichiersSection(e), ...section('### Papercuts signalés', lignes(e.papercuts))]
}

/** Ce que l'orchestrateur a déclaré avec noter, présenté comme tel ; rien pour le filet. */
function declare(d: NoteFlowDeclare | undefined): string[] {
  const corps = [
    ...si(ligne(d?.resume), [ligne(d?.resume), '']),
    ...section('### Fait', lignes(d?.fait)),
    ...section('### Décisions', lignes(d?.decisions)),
    ...section('### Pièges', lignes(d?.pieges)),
  ]
  return si(corps.length, ["## Déclaré par l'orchestrateur", '', '*Non vérifié par revo-flow : ce que l’orchestrateur a écrit avec noter.*', '', ...corps])
}

/** Le lien vers une note qui se résout ; undefined sinon. */
const lienSi = (an: Annuaire, nom: string): string | undefined => {
  const v = vise(an, nom)
  return v === undefined ? undefined : v.parAlias ? '[[' + v.nom + '|' + nom + ']]' : '[[' + v.nom + ']]'
}

/** Projet (s'il a une note), notes utilisées (en texte si elles ne se résolvent pas), fiches du cache (en texte sauf note du même nom), hub. */
function liens(e: NoteFlowEntree, notes: string[], an: Annuaire): string[] {
  const projet = lienSi(an, nomLien(e.projet))
  const fiches = uniq(lignes(e.fiches)).map(f => lienSi(an, nomLien(f)) ?? 'fiche cache « ' + f + ' »')
  return section('## Liens', [
    ...si(projet, ['Projet : ' + projet]),
    ...si(notes.length, ['Notes du coffre utilisées : ' + notes.map(n => '[[' + n + ']]').join(', ')]),
    ...si(fiches.length, ['Fiches du cache touchées : ' + fiches.join(', ')]),
    'Tous les flows : [[' + HUB_FLOWS + ']]',
  ])
}

/**
 * Le texte de la note de flow, au « Modèle de note de flow » : frontmatter (type flow, tags, maj, projet, branche, verdict, cout, notes-lues,
 * sources), titre, « Constaté par revo-flow » (porte, critères, durée, coût, notes servies, rapport, fichiers, papercuts : du calculé seulement), « Déclaré par
 * l'orchestrateur » (résumé, fait, décisions, pièges de noter, présentés comme non vérifiés ; absent pour le filet, tagué flow/auto),
 * « Liens » (projet, notes utilisées, fiches du cache, hub). Un lien qui ne se résout pas dans l'index devient du texte ; tout passe au masque.
 */
export function renduNoteFlow(entree: NoteFlowEntree, index?: CoffreIndex): string {
  const e: NoteFlowEntree = entree && typeof entree === 'object' ? entree : { titre: '', date: '' }
  const an = annuaire(index, [HUB_FLOWS])
  const notes = uniq([...lignes(e.notesLues), ...lignes(e.declare?.liens)].map(nomLien).filter(n => n !== ''))
  const corps = ['', '# ' + (ligne(e.titre) || 'Flow'), '', ...constate(e), ...declare(e.declare), ...liens(e, notes, an)]
  return masqueSecrets([...frontmatter(e), ...resoudreLiens(corps.join('\n'), index, [HUB_FLOWS]).split('\n')].join('\n').replace(/\n+$/, '\n'))
}

const objet = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
const sansPuce = (s: string): string => s.replace(/^\s*[-*]\s+/, '')

/** Une liste de noter : un tableau de textes, ou un texte à une ligne par point ; undefined si vide. */
function listeNoter(v: unknown): string[] | undefined {
  const l = typeof v === 'string' ? lignes(v.split(/\r?\n/).map(sansPuce)) : lignes(v)
  return l.length ? l : undefined
}

const CHAMPS_LISTE = ['fait', 'decisions', 'pieges', 'liens'] as const

/** Ce que l'outil noter reçoit, lu sans confiance : des textes et des listes de textes (une liste peut venir en texte, une ligne par point). */
export function lisNoter(input: unknown): NoteFlowDeclare {
  const o = objet(input)
  const champs: [keyof NoteFlowDeclare, string[] | string | undefined][] = [['resume', ligne(o.resume) || undefined], ...CHAMPS_LISTE.map(k => [k, listeNoter(o[k])] as [keyof NoteFlowDeclare, string[] | undefined])]
  return Object.fromEntries(champs.filter(([, v]) => v !== undefined)) as NoteFlowDeclare
}

// ── Le hub « Flows revo-flow » ───────────────────────────────────────────

/** La ligne d'un flow dans le hub. */
export type LigneHub = {
  /** Le nom du fichier de la note, avec ou sans .md. */
  nom: string
  /** VerifJournal.etat, comme NoteFlowEntree.porte. */
  porte?: string
}

const ligneHub = (l: LigneHub): string => '- [[' + nomLien(texte(l.nom).replace(/\.md$/i, '')) + ']] · ' + verdictNote(l.porte)

/** Le hub créé au premier flow. */
const hubNeuf = (date: string, l: string): string =>
  ['---', 'type: hub', 'tags: [revo-flow, flow]', 'maj: ' + yaml(ligne(date).slice(0, 10)), '---', '', '# ' + HUB_FLOWS, '', 'Les notes de flow écrites par revo-flow, la plus récente en haut.', '', l, ''].join('\n')

/** La ligne qui ferme le frontmatter ; -1 sans frontmatter. */
const finFront = (ls: string[]): number => (ls[0]?.trim() === '---' ? ls.findIndex((x, i) => i > 0 && x.trim() === '---') : -1)

/** La clé maj du frontmatter (avant la ligne fin) mise à la date, si elle existe. */
function majFront(ls: string[], fin: number, date: string): void {
  const maj = ls.findIndex((x, i) => i < fin && /^maj\s*:/.test(x))
  if (maj > 0) ls[maj] = 'maj: ' + yaml(ligne(date).slice(0, 10))
}

/** La ligne en tête de la première liste après le frontmatter, sinon à la fin (avant la ligne vide finale). */
function insereLigne(ls: string[], fin: number, l: string): void {
  const liste = ls.findIndex((x, i) => i > fin && /^\s*[-*]\s/.test(x))
  ls.splice(liste >= 0 ? liste : ls.length - (ls[ls.length - 1] === '' ? 1 : 0), 0, l)
}

/** Le hub existant, la ligne en tête de la première liste (ou à la fin s'il n'en a pas), maj du frontmatter à la date. */
function hubComplete(contenu: string, date: string, l: string): string {
  const eol = contenu.includes('\r\n') ? '\r\n' : '\n'
  const ls = contenu.split(/\r?\n/)
  const fin = finFront(ls)
  majFront(ls, fin, date)
  insereLigne(ls, fin, l)
  return ls.join(eol)
}

/**
 * Le contenu du hub « Flows revo-flow » après le flow : créé s'il n'existe pas (contenu undefined ou vide), sinon la ligne du flow
 * « - [[nom]] · verdict » ajoutée en tête de liste ; sans doublon (une note déjà citée laisse le hub tel quel). La ligne passe au masque.
 */
export function majHubFlows(contenu: string | undefined, date: string, flow: LigneHub): string {
  const l = masqueSecrets(ligneHub(flow ?? { nom: '' }))
  const lien = l.slice(2, l.indexOf(']]') + 2)
  if (!texte(contenu).trim()) return hubNeuf(date, l)
  return cle(texte(contenu)).includes(cle(lien)) ? texte(contenu) : hubComplete(texte(contenu), date, l)
}
