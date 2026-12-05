// Le bilan des flows (v3.13) : relire les derniers rapports d'un projet, un verdict par flow, les échecs qui reviennent et le score
// par version de revo-flow (l'éval : une version ne se garde que si son score monte).
// Pur : des textes de rapports en entrée, un texte en sortie ; rien ne lève, un rapport illisible est écarté.

export type BilanPorte = 'verte' | 'rouge' | 'acceptee' | 'absente'
export type BilanArchi = 'conforme' | 'ko' | 'absente' | 'leger'
export type BilanPreuve = 'ok' | 'ratee'
export type BilanCriteres = { total: number; ok: number; ko: number; nonVerifiable: number; sansVerdict: number }

/** Ce que le rapport laisse pour la machine, dans le bloc `<!-- revo-flow:bilan {json} -->` (schéma 1). */
export type BilanFlow = {
  v: 1
  /** La version de revo-flow qui a écrit le rapport ; absente si plugin.json était illisible. */
  version?: string
  projet: string
  /** Date ISO de fin du flow. */
  fin: string
  leger: boolean
  porte: BilanPorte
  /**
   * La porte n'a vu aucun fichier du flow : aucune de ses commandes (hors score CRAP) n'en a concerné un. Depuis la v3.14, c'est le
   * verdict « non vérifié : porte aveugle » ; un flow sans fichier modifié n'est pas aveugle (« rien à vérifier »), à la relecture aussi.
   */
  porteAveugle: boolean
  criteres: BilanCriteres
  archi: BilanArchi
  triches: number
  preuve: { mobile?: BilanPreuve; web?: BilanPreuve }
  agents: number
  coutUsd?: number
  /** Le worktree voisin où le flow a écrit (v3.15, « ../router_app-1021 ») ; absent : la racine du projet. */
  worktree?: string
  /** Les fichiers du flow dans ce worktree, relatifs à lui (50 au plus) ; seulement avec worktree. */
  fichiers?: string[]
}

/** Un rapport relu : le bilan, le titre du flow, et la version telle que le score la groupe. */
export type BilanLu = Omit<BilanFlow, 'version'> & { titre: string; version: string }

export type Verdict = 'solide' | 'fragile' | 'rouge'

export const BILAN_MARQUE = 'revo-flow:bilan'
/** La version des rapports sans bloc, écrits avant la 3.13. */
export const AVANT_313 = 'avant 3.13'
const VERSION_INCONNUE = 'version inconnue'
/** Sous ce nombre de flows, une version ne se compare pas. */
export const FLOWS_MIN = 5
const CAUSES_MAX = 5
const TITRE_MAX = 60

// ── Le bloc du rapport ────────────────────────────────────────────────────

/** Le bloc invisible ajouté à la fin du rapport : une ligne, « -- » échappé pour ne jamais fermer le commentaire. */
export function blocBilan(b: BilanFlow): string {
  return `<!-- ${BILAN_MARQUE} ${JSON.stringify(b).replace(/--/g, '-\\u002d')} -->`
}

const BLOC = new RegExp(`<!-- ${BILAN_MARQUE} (\\{.*\\}) -->`)

/** Le JSON du bloc, ou undefined s'il n'y en a pas ou s'il est illisible. */
function jsonDuBloc(texte: string): Record<string, unknown> | undefined {
  const m = BLOC.exec(texte)
  if (!m) return undefined
  try {
    const o = JSON.parse(m[1]!) as unknown
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const nombre = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
const texteOu = (v: unknown, defaut: string): string => (typeof v === 'string' && v ? v : defaut)
const parmi = <T extends string>(v: unknown, liste: readonly T[], defaut: T): T => (liste.includes(v as T) ? (v as T) : defaut)

/** Les compteurs de critères d'un bloc, chacun à 0 s'il manque. */
function criteresLus(v: unknown): BilanCriteres {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  return { total: nombre(o.total), ok: nombre(o.ok), ko: nombre(o.ko), nonVerifiable: nombre(o.nonVerifiable), sansVerdict: nombre(o.sansVerdict) }
}

const PREUVES: readonly BilanPreuve[] = ['ok', 'ratee']

/** Les preuves d'un bloc : seules les valeurs connues sont gardées. */
function preuveLue(v: unknown): BilanFlow['preuve'] {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const mobile = PREUVES.find(p => p === o.mobile)
  const web = PREUVES.find(p => p === o.web)
  return { ...(mobile ? { mobile } : {}), ...(web ? { web } : {}) }
}

/** Le bilan d'un rapport qui porte le bloc (3.13 et suivantes). */
function lireBloc(o: Record<string, unknown>, titre: string): BilanLu {
  return {
    v: 1,
    titre,
    version: texteOu(o.version, VERSION_INCONNUE),
    projet: texteOu(o.projet, ''),
    fin: texteOu(o.fin, ''),
    leger: o.leger === true,
    porte: parmi(o.porte, ['verte', 'rouge', 'acceptee', 'absente'], 'absente'),
    porteAveugle: o.porteAveugle === true,
    criteres: criteresLus(o.criteres),
    archi: parmi(o.archi, ['conforme', 'ko', 'absente', 'leger'], 'absente'),
    triches: nombre(o.triches),
    preuve: preuveLue(o.preuve),
    agents: nombre(o.agents),
    ...(typeof o.coutUsd === 'number' ? { coutUsd: nombre(o.coutUsd) } : {}),
  }
}

// ── Les anciens rapports (sans bloc) ─────────────────────────────────────

const ligne = (texte: string, re: RegExp): string | undefined => re.exec(texte)?.[1]?.trim()

/** « **Projet** : router_app · main » : le projet, sans la branche. */
const projetAncien = (texte: string) => ligne(texte, /^\*\*Projet\*\* : ([^·\n]+)/m) ?? ''

/** « **Fin** : terminé, le 2026-11-05 19:43 » : « 2026-11-05T19:43 » (heure locale). */
const finAncienne = (texte: string) => (ligne(texte, /^\*\*Fin\*\* : [^\n]*?le (\d{4}-\d{2}-\d{2} \d{2}:\d{2})/m) ?? '').replace(' ', 'T')

/** Le verdict de la porte : vérifié, accepté rouge, non vérifié ou en erreur ; sinon pas de porte (absente, désactivée, observée). */
function porteAncienne(texte: string): BilanPorte {
  const v = ligne(texte, /^\*\*Verdict\*\* : (.*)$/m) ?? ''
  if (v.includes('accepté par l')) return 'acceptee'
  if (v.startsWith('vérifié')) return 'verte'
  return /^(non vérifié|erreur)/.test(v) ? 'rouge' : 'absente'
}

/** Les commandes de la porte (« - ✓ `dart-analyze` : … ») hors crap, et leur suite de ligne. */
const commandesAnciennes = (texte: string) => [...texte.matchAll(/^- [✓✗–⚠] `([^`]+)` : (.*)$/gm)].filter(m => m[1] !== 'crap').map(m => m[2]!)

/** Porte aveugle : toutes les commandes de la porte sans fichier concerné. */
function aveugleAncien(texte: string): boolean {
  const cmds = commandesAnciennes(texte)
  return cmds.length > 0 && cmds.every(c => c.includes('aucun fichier'))
}

const VERDICTS_CRITERE: Record<string, keyof Omit<BilanCriteres, 'total'>> = { 'ok ✓': 'ok', 'ko ✗': 'ko', 'non vérifiable': 'nonVerifiable', 'sans verdict': 'sansVerdict' }

/** Les critères de la section « Critères d'acceptation » : « - **C1** texte : ok ✓ · preuve web ». */
function criteresAnciens(texte: string): BilanCriteres {
  const c: BilanCriteres = { total: 0, ok: 0, ko: 0, nonVerifiable: 0, sansVerdict: 0 }
  for (const m of texte.matchAll(/^- \*\*C\d+\*\* .*? : (ok ✓|ko ✗|non vérifiable|sans verdict)(?: · preuve (?:web|mobile))*\s*$/gm)) {
    c.total++
    c[VERDICTS_CRITERE[m[1]!]!]++
  }
  return c
}

const ARCHI_LUE: [string, BilanArchi][] = [
  ['conforme', 'conforme'],
  ['terminé sans revue', 'absente'],
  ['en attente', 'absente'],
]

/** La revue d'architecture : mode léger, conforme, ko (ou non vérifiable), sinon absente. */
function archiAncienne(texte: string): BilanArchi {
  if (/^Mode léger : porte seule/m.test(texte)) return 'leger'
  const r = ligne(texte, /^\*\*Revue du vérificateur\*\* : (.*)$/m)
  if (r === undefined) return 'absente'
  return ARCHI_LUE.find(([p]) => r.startsWith(p))?.[1] ?? 'ko'
}

/** Le nombre de triches : « 2 triches détectées » (En clair ou exceptions de la porte), le plus grand vu. */
const trichesAnciennes = (texte: string) => Math.max(0, ...[...texte.matchAll(/(\d+) triches? détectées?/g)].map(m => Number(m[1])))

/** La preuve web ou mobile : ok avec au moins une capture, ratée si demandée sans capture, absente sinon. */
function preuveAncienne(texte: string, nom: 'web' | 'mobile'): BilanPreuve | undefined {
  const l = ligne(texte, new RegExp(`^\\*\\*Preuve ${nom}\\*\\* : (.*)$`, 'm'))
  if (!l || l.startsWith('*Absent')) return undefined
  return /\d+ captures? :/.test(l) ? 'ok' : 'ratee'
}

function preuvesAnciennes(texte: string): BilanFlow['preuve'] {
  const mobile = preuveAncienne(texte, 'mobile')
  const web = preuveAncienne(texte, 'web')
  return { ...(mobile ? { mobile } : {}), ...(web ? { web } : {}) }
}

/** Le bilan d'un rapport d'avant la 3.13, tiré de ses sections (En clair, porte, critères, architecture). */
function lireAncien(texte: string, titre: string): BilanLu {
  const archi = archiAncienne(texte)
  return {
    v: 1,
    titre,
    version: AVANT_313,
    projet: projetAncien(texte),
    fin: finAncienne(texte),
    leger: archi === 'leger',
    porte: porteAncienne(texte),
    porteAveugle: aveugleAncien(texte),
    criteres: criteresAnciens(texte),
    archi,
    triches: trichesAnciennes(texte),
    preuve: preuvesAnciennes(texte),
    agents: Number(ligne(texte, /^\*\*(\d+) agents? · /m) ?? 0),
  }
}

/** La section des fichiers d'un rapport de flow sans fichier modifié. */
const SANS_FICHIER = 'aucun fichier modifié pendant ce flow'

/**
 * Un rapport relu : le bloc quand il existe, sinon ses sections ; undefined si ce n'est pas un rapport de flow. Un flow sans fichier
 * modifié n'est jamais une porte aveugle (règle de la v3.14, appliquée aux anciens rapports pour comparer les versions à règle égale).
 */
export function lireRapport(texte: string): BilanLu | undefined {
  const t = String(texte ?? '')
  const titre = ligne(t, /^# Rapport : (.+)$/m)
  if (!titre) return undefined
  const o = jsonDuBloc(t)
  const b = o ? lireBloc(o, titre) : lireAncien(t, titre)
  return t.includes(SANS_FICHIER) ? { ...b, porteAveugle: false } : b
}

// ── Verdicts et causes ───────────────────────────────────────────────────

const criteresOk = (b: BilanLu) => (b.criteres.total > 0 ? b.criteres.ok === b.criteres.total : b.leger)
const archiOk = (b: BilanLu) => b.archi === 'conforme' || b.archi === 'leger'

/** Ce qui rend une porte verte solide : non aveugle, critères tous ok (aucun en mode léger), architecture conforme ou léger, 0 triche. */
function estSolide(b: BilanLu): boolean {
  return !b.porteAveugle && b.triches === 0 && archiOk(b) && criteresOk(b)
}

/** solide : porte verte et estSolide ; fragile : porte verte sans plus ; rouge sinon. */
export function verdictDe(b: BilanLu): Verdict {
  if (b.porte !== 'verte') return 'rouge'
  return estSolide(b) ? 'solide' : 'fragile'
}

const fois = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`
const si = (ok: boolean) => (ok ? 1 : 0)

/** Ce qui peut clocher dans un flow : une clé pour les regrouper, le nombre (0 : rien), le texte en clair. */
const CAUSES: { cle: string; n: (b: BilanLu) => number; texte: (n: number) => string }[] = [
  { cle: 'porte rouge', n: b => si(b.porte === 'rouge'), texte: () => 'porte rouge' },
  { cle: 'fini rouge accepté', n: b => si(b.porte === 'acceptee'), texte: () => 'fini rouge accepté' },
  { cle: 'pas de porte', n: b => si(b.porte === 'absente'), texte: () => 'pas de porte' },
  { cle: 'porte aveugle', n: b => si(b.porteAveugle), texte: () => 'porte aveugle' },
  { cle: 'critères non vérifiables', n: b => b.criteres.nonVerifiable, texte: n => fois(n, 'critère non vérifiable', 'critères non vérifiables') },
  { cle: 'critères sans verdict', n: b => b.criteres.sansVerdict, texte: n => fois(n, 'critère sans verdict', 'critères sans verdict') },
  { cle: 'critères ko', n: b => b.criteres.ko, texte: n => fois(n, 'critère ko', 'critères ko') },
  { cle: 'aucun critère', n: b => si(!b.criteres.total && !b.leger), texte: () => 'aucun critère' },
  { cle: 'triche', n: b => b.triches, texte: n => `triche ×${n}` },
  { cle: "revue d'architecture ko", n: b => si(b.archi === 'ko'), texte: () => "revue d'architecture ko" },
  { cle: "pas de revue d'architecture", n: b => si(b.archi === 'absente'), texte: () => "pas de revue d'architecture" },
  { cle: 'preuve mobile ratée', n: b => si(b.preuve.mobile === 'ratee'), texte: () => 'preuve mobile ratée' },
  { cle: 'preuve web ratée', n: b => si(b.preuve.web === 'ratee'), texte: () => 'preuve web ratée' },
]

/** Ce qui a cloché dans un flow, dans l'ordre de CAUSES. */
export function causesDe(b: BilanLu): { cle: string; texte: string }[] {
  return CAUSES.flatMap(c => {
    const n = c.n(b)
    return n > 0 ? [{ cle: c.cle, texte: c.texte(n) }] : []
  })
}

/** Les causes les plus fréquentes, avec leur nombre de flows (5 au plus). */
export function echecsRecurrents(flows: readonly BilanLu[], max = CAUSES_MAX): { cle: string; flows: number }[] {
  const compte = new Map<string, number>()
  for (const c of flows.flatMap(causesDe)) compte.set(c.cle, (compte.get(c.cle) ?? 0) + 1)
  return [...compte].map(([cle, n]) => ({ cle, flows: n })).sort((a, b) => b.flows - a.flows).slice(0, max)
}

// ── Score par version (l'éval) ───────────────────────────────────────────

export type ScoreVersion = { version: string; flows: number; solides: number; prouves: number; flous: number; trichesParFlow: number }

const pct = (n: number, sur: number) => (sur ? Math.round((n / sur) * 100) : 0)
const somme = (flows: readonly BilanLu[], f: (b: BilanLu) => number) => flows.reduce((s, b) => s + f(b), 0)

/** Le score d'une version : % solides, % de critères prouvés (ok), % non vérifiables ou sans verdict, triches par flow. */
function scoreDe(version: string, flows: readonly BilanLu[]): ScoreVersion {
  const criteres = somme(flows, b => b.criteres.total)
  return {
    version,
    flows: flows.length,
    solides: pct(flows.filter(b => verdictDe(b) === 'solide').length, flows.length),
    prouves: pct(somme(flows, b => b.criteres.ok), criteres),
    flous: pct(somme(flows, b => b.criteres.nonVerifiable + b.criteres.sansVerdict), criteres),
    trichesParFlow: Math.round((somme(flows, b => b.triches) / Math.max(1, flows.length)) * 10) / 10,
  }
}

/** « 3.12.0 » → [3, 12, 0] ; « avant 3.13 » et une version illisible passent avant toutes les autres. */
const rangVersion = (v: string): number[] => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : [-1])

function compareVersions(a: string, b: string): number {
  const x = rangVersion(a)
  const y = rangVersion(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** Le score de chaque version, de la plus ancienne à la plus récente. */
export function scoreParVersion(flows: readonly BilanLu[]): ScoreVersion[] {
  const groupes = new Map<string, BilanLu[]>()
  for (const b of flows) groupes.set(b.version, [...(groupes.get(b.version) ?? []), b])
  return [...groupes.keys()].sort(compareVersions).map(v => scoreDe(v, groupes.get(v)!))
}

const monte = (avant: ScoreVersion, apres: ScoreVersion) => apres.solides > avant.solides && apres.prouves >= avant.prouves
const baisse = (avant: ScoreVersion, apres: ScoreVersion) => apres.solides < avant.solides || apres.prouves < avant.prouves

/** Le mot de l'éval : garde si % solides monte sans que % prouvés baisse ; à revoir si l'un baisse ; stable sinon. */
export function motEval(avant: ScoreVersion, apres: ScoreVersion): string {
  if (Math.min(avant.flows, apres.flows) < FLOWS_MIN) return 'trop peu de flows'
  if (monte(avant, apres)) return 'garde'
  return baisse(avant, apres) ? 'à revoir' : 'stable'
}

const fleche = (avant: number, apres: number) => (apres > avant ? '↑' : apres < avant ? '↓' : '→')

/** La comparaison de la dernière version à la précédente ; une ligne qui le dit s'il n'y a qu'une version. */
function comparaison(scores: readonly ScoreVersion[]): string {
  const apres = scores.at(-1)
  const avant = scores.at(-2)
  if (!apres || !avant) return 'Une seule version dans ces flows : rien à comparer.'
  return `${apres.version} contre ${avant.version} : solides ${avant.solides} % → ${apres.solides} % ${fleche(avant.solides, apres.solides)}, prouvés ${avant.prouves} % → ${apres.prouves} % ${fleche(avant.prouves, apres.prouves)} : ${motEval(avant, apres)}.`
}

// ── Le texte de /revo-flow bilan ─────────────────────────────────────────

const virgule = (n: number) => String(n).replace('.', ',')
const court = (s: string) => (s.length > TITRE_MAX ? `${s.slice(0, TITRE_MAX - 1).trimEnd()}…` : s)
/** La date d'un flow (jour), pour la ligne et le tri. */
const jour = (b: BilanLu) => b.fin.slice(0, 10) || '????-??-??'
const tri = (b: BilanLu) => b.fin.replace(' ', 'T').slice(0, 16)

/** La ligne d'un flow : date, verdict, titre, et ce qui a cloché. */
function ligneFlow(b: BilanLu): string {
  const causes = causesDe(b).map(c => c.texte)
  return `- ${jour(b)} · ${verdictDe(b).padEnd(7)} · ${court(b.titre)}${causes.length ? ` : ${causes.join(', ')}` : ''}`
}

const ligneScore = (s: ScoreVersion) =>
  `- ${s.version} : ${fois(s.flows, 'flow', 'flows')} · ${s.solides} % solides · ${s.prouves} % critères prouvés · ${s.flous} % non vérifiables ou sans verdict · ${virgule(s.trichesParFlow)} triche par flow`

/** Les n derniers flows du projet, les plus récents d'abord. */
export function derniersFlows(textes: readonly string[], projet: string, n: number): BilanLu[] {
  const lus = textes.map(lireRapport).filter((b): b is BilanLu => b !== undefined && b.projet === projet)
  return lus.sort((a, b) => (tri(a) < tri(b) ? 1 : tri(a) > tri(b) ? -1 : 0)).slice(0, Math.max(1, Math.floor(n)))
}

/** Le compte des verdicts : « 2 solides · 20 fragiles · 8 rouges ». */
function compteVerdicts(flows: readonly BilanLu[]): string {
  const n = (v: Verdict) => flows.filter(b => verdictDe(b) === v).length
  return `${fois(n('solide'), 'solide', 'solides')} · ${fois(n('fragile'), 'fragile', 'fragiles')} · ${fois(n('rouge'), 'rouge', 'rouges')}`
}

/**
 * Le texte de /revo-flow bilan : les n derniers flows du projet (30 par défaut), une ligne chacun, les échecs qui reviennent, puis le
 * score par version et l'éval de la dernière contre la précédente.
 */
export function bilanText(textes: readonly string[], projet: string, n = 30): string {
  const flows = derniersFlows(textes, projet, n)
  if (!flows.length) return `revo-flow bilan · ${projet} : aucun rapport de flow pour ce projet.`
  const recurrents = echecsRecurrents(flows)
  const scores = scoreParVersion(flows)
  return [
    `revo-flow bilan · ${projet} : ${fois(flows.length, 'flow', 'flows')}, du ${jour(flows.at(-1)!)} au ${jour(flows[0]!)} : ${compteVerdicts(flows)}`,
    '',
    ...flows.map(ligneFlow),
    '',
    'Échecs récurrents :',
    ...(recurrents.length ? recurrents.map((r, i) => `${i + 1}. ${r.cle} : ${fois(r.flows, 'flow', 'flows')}`) : ['aucun']),
    '',
    'Score par version :',
    ...scores.map(ligneScore),
    comparaison(scores),
  ].join('\n')
}
