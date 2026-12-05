/**
 * La commande de lancement de la preuve mobile (v3.15) : les configurations d'une app Flutter, lues dans .vscode/launch.json (JSONC
 * toléré), sinon dans les productFlavors de android/app/build.gradle(.kts) avec env/<flavor>.json s'il existe, sinon flutter run nu ;
 * les arguments par plateforme (sur iOS, --flavor seulement si un schéma Xcode du même nom existe) ; le choix gardé par projet ; le
 * lancement précoce quand le plan parle de preuve mobile.
 * Module PUR, sans `$` ni accès disque : les fichiers lus et les sondes viennent de l'appelant (mobile-flux.ts).
 */
import type { FlowAgent } from '../../types'
import type { Appareil, MobileApp, MobileChoix } from '../../types/verif'
import { isVerifier } from '../lib'

export type Plateforme = 'android' | 'ios'
/** Les arguments d'une configuration : par plateforme, ou « toutes » quand le nom ne dit rien. */
type ArgsParPlateforme = Partial<Record<Plateforme | 'toutes', string[]>>
/** Une configuration de lancement : son nom court (« dev »), ses arguments et d'où elle vient. */
export type ConfigLancement = { nom: string; args: ArgsParPlateforme; origine: 'launch.json' | 'gradle' }
/** Ce que la preuve mobile sait lancer : les configurations (la première détectée d'abord) et les schémas Xcode du projet. */
export type Lancement = { configs: ConfigLancement[]; schemas: string[] }
/** Le lancement choisi : l'appareil, et la configuration quand le projet en a. */
export type Choix = { appareil: Appareil; config?: ConfigLancement | undefined }

export const LAUNCH_JSON = '.vscode/launch.json'
export const GRADLES = ['android/app/build.gradle.kts', 'android/app/build.gradle']
/** Les fichiers que lancementsDe lit s'ils existent. */
export const LANCEMENT_FICHIERS = [LAUNCH_JSON, ...GRADLES]
/** Le fichier d'environnement d'un flavor, relatif à la racine. */
export const envDuFlavor = (f: string) => `env/${f}.json`

// ── JSONC ─────────────────────────────────────────────────────────────────

const CHAINE_OU_COMMENTAIRE = /"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g
const CHAINE_OU_COMMENTAIRE_GROOVY = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g

/** Le texte sans ses commentaires // et /* *\/, les chaînes intactes (guillemets simples aussi pour Gradle). */
export function sansCommentaires(text: string, groovy = false): string {
  return text.replace(groovy ? CHAINE_OU_COMMENTAIRE_GROOVY : CHAINE_OU_COMMENTAIRE, m => (m.startsWith('/') ? '' : m))
}

/** Un JSON avec commentaires et virgules finales (launch.json de VS Code), ou undefined s'il reste illisible. */
export function lireJsonc(text: string): unknown {
  try {
    return JSON.parse(sansCommentaires(text).replace(/("(?:[^"\\\n]|\\.)*")|,(\s*[}\]])/g, (_m, s: string | undefined, fin: string) => s ?? fin))
  } catch {
    return undefined
  }
}

// ── .vscode/launch.json ──────────────────────────────────────────────────

const chaines = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const chaine = (v: unknown): string => (typeof v === 'string' ? v : '')

/** La plateforme d'une configuration d'après son nom et son appareil : web et bureau écartés, rien de dit → toutes. */
const PLATEFORMES: [RegExp, Plateforme | 'toutes' | 'autre'][] = [
  [/\b(?:chrome|edge|web|web-server|macos|windows|linux)\b/i, 'autre'],
  [/\bandroid\b/i, 'android'],
  [/\b(?:ios|iphone|ipad)\b/i, 'ios'],
]
const plateformeDe = (nom: string, deviceId: string) => PLATEFORMES.find(([re]) => re.test(`${nom} ${deviceId}`))?.[1] ?? 'toutes'

/** La valeur d'une option (`--flavor dev` ou `--flavor=dev`), ou undefined. */
export function valeurOption(args: string[], opt: string): string | undefined {
  const i = args.indexOf(opt)
  if (i >= 0) return args[i + 1]
  return args.find(a => a.startsWith(`${opt}=`))?.slice(opt.length + 1)
}

/** Le nom court d'une configuration : son flavor, sinon son fichier env/<nom>.json, sinon son nom. */
function nomCourt(args: string[], nom: string): string {
  const env = /^--dart-define-from-file=(?:.*\/)?([^/]+)\.json$/.exec(args.find(a => a.startsWith('--dart-define-from-file=')) ?? '')?.[1]
  return valeurOption(args, '--flavor') ?? env ?? nom
}

/** Les arguments d'une configuration launch.json : args, puis le mode (release, profile) et le point d'entrée s'il n'est pas lib/main.dart. */
function argsDeConfig(c: Record<string, unknown>): string[] {
  const mode = chaine(c.flutterMode)
  const program = chaine(c.program)
  return [...chaines(c.args), ...(mode === 'release' || mode === 'profile' ? [`--${mode}`] : []), ...(program && program !== 'lib/main.dart' ? ['-t', program] : [])]
}

type Entree = { nom: string; plateforme: Plateforme | 'toutes' | 'autre'; args: string[] }

const objet = (c: unknown) => (c && typeof c === 'object' ? c : {}) as Record<string, unknown>

/** Une configuration dart lancée (pas attachée) de launch.json, ou undefined. */
function entreeDe(c: unknown): Entree | undefined {
  const o = objet(c)
  if (o.type !== 'dart' || o.request === 'attach') return undefined
  const args = argsDeConfig(o)
  const nom = chaine(o.name)
  return { nom: nomCourt(args, nom || 'dart'), plateforme: plateformeDe(nom, chaine(o.deviceId)), args }
}

/** Les entrées regroupées par nom court, la première de chaque plateforme gardée ; web et bureau écartés. */
function grouper(entrees: Entree[], origine: ConfigLancement['origine']): ConfigLancement[] {
  const out = new Map<string, ConfigLancement>()
  for (const e of entrees.filter(x => x.plateforme !== 'autre')) {
    const c = out.get(e.nom) ?? { nom: e.nom, args: {}, origine }
    c.args[e.plateforme as Plateforme | 'toutes'] ??= e.args
    out.set(e.nom, c)
  }
  return [...out.values()]
}

/** Les configurations mobiles de .vscode/launch.json (type dart), dans l'ordre du fichier ; illisible → []. */
export function configsDeLaunch(text: string | undefined): ConfigLancement[] {
  const j = lireJsonc(chaine(text)) as { configurations?: unknown } | undefined
  const liste = Array.isArray(j?.configurations) ? j.configurations : []
  return grouper(liste.map(entreeDe).filter((e): e is Entree => !!e), 'launch.json')
}

// ── android/app/build.gradle(.kts) ───────────────────────────────────────

/** Le contenu du bloc qui commence à l'accolade `debut` (sans ses accolades) ; jusqu'à la fin si elle ne se ferme pas. */
function blocApres(t: string, debut: number): string {
  let prof = 0
  for (const m of t.slice(debut).matchAll(/[{}]/g)) {
    prof += m[0] === '{' ? 1 : -1
    if (prof === 0) return t.slice(debut + 1, debut + m.index)
  }
  return t.slice(debut + 1)
}

/** Les sous-blocs écrasés en « <> », de l'intérieur vers l'extérieur : seuls les noms du premier niveau restent lisibles. */
function aplatir(bloc: string): string {
  let t = bloc
  for (let avant = ''; avant !== t; ) {
    avant = t
    t = t.replace(/\{[^{}]*\}/g, '<>')
  }
  return t
}

const NON_FLAVORS = new Set(['all', 'configureEach', 'each', 'forEach', 'matching', 'whenObjectAdded'])
const TETE_FLAVOR = /\b(?:create|register|maybeCreate|getByName|named)\s*\(\s*["']([\w.-]+)["']\s*\)\s*<>|\b([A-Za-z_]\w*)\s*<>/g

/** Les flavors de android/app/build.gradle(.kts) : create("dev") { … } (Kotlin) ou dev { … } (Groovy) dans productFlavors. */
export function flavorsGradle(text: string | undefined): string[] {
  const t = sansCommentaires(chaine(text), true)
  const i = t.search(/\bproductFlavors\s*\{/)
  if (i < 0) return []
  const noms = [...aplatir(blocApres(t, t.indexOf('{', i))).matchAll(TETE_FLAVOR)].map(m => m[1] ?? m[2] ?? '')
  return [...new Set(noms.filter(n => n && !NON_FLAVORS.has(n)))]
}

/** Les flavors du projet, d'après le premier build.gradle lu (.kts d'abord). */
export const flavorsDe = (read: Record<string, string | undefined>): string[] => flavorsGradle(GRADLES.map(p => read[p]).find(t => typeof t === 'string'))

/** Une configuration par flavor : --flavor, et --dart-define-from-file=env/<flavor>.json quand ce fichier existe (envs). */
function configsDeGradle(flavors: string[], envs: string[]): ConfigLancement[] {
  return flavors.map(f => ({ nom: f, args: { toutes: ['--flavor', f, ...(envs.includes(f) ? [`--dart-define-from-file=${envDuFlavor(f)}`] : [])] }, origine: 'gradle' as const }))
}

/**
 * Les configurations de lancement d'une app Flutter, dans l'ordre : celles de .vscode/launch.json, sinon les flavors Gradle (envs :
 * ceux dont env/<flavor>.json existe), sinon aucune (flutter run nu).
 */
export function lancementsDe(input: { read: Record<string, string | undefined>; envs?: string[] }): ConfigLancement[] {
  const launch = configsDeLaunch(input.read[LAUNCH_JSON])
  return launch.length ? launch : configsDeGradle(flavorsDe(input.read), input.envs ?? [])
}

/** Les schémas Xcode d'une liste de fichiers xcschemes (« Runner.xcscheme » → « Runner »). */
export const schemasDe = (fichiers: string[]): string[] => fichiers.filter(f => f.endsWith('.xcscheme')).map(f => f.slice(0, -'.xcscheme'.length))

// ── Arguments par plateforme ─────────────────────────────────────────────

/** Les arguments écrits pour la plateforme, sinon ceux de toutes, sinon ceux de l'autre plateforme. */
function argsBruts(c: ConfigLancement, p: Plateforme): string[] {
  return c.args[p] ?? c.args.toutes ?? c.args[p === 'ios' ? 'android' : 'ios'] ?? []
}

/** Les arguments sans --flavor (et sa valeur) quand aucun schéma Xcode ne porte ce nom. */
function sansFlavorOrphelin(args: string[], schemas: string[]): string[] {
  const flavor = valeurOption(args, '--flavor')
  if (!flavor || schemas.includes(flavor)) return args
  return args.filter((a, i) => a !== '--flavor' && !a.startsWith('--flavor=') && args[i - 1] !== '--flavor')
}

/** Les arguments de flutter run pour une configuration et une plateforme ; sur iOS, --flavor seulement si un schéma du même nom existe. */
export function argsPour(c: ConfigLancement | undefined, p: Plateforme, schemas: string[]): string[] {
  const args = c ? argsBruts(c, p) : []
  return p === 'ios' ? sansFlavorOrphelin(args, schemas) : args
}

const ENV_OPT = '--dart-define-from-file='

/**
 * Les arguments pour un lancement depuis un autre dossier que la racine (worktree voisin, v3.15) : un fichier env relatif est pris dans
 * la racine, où il existe (env/*.json est souvent ignoré par git, donc absent du worktree).
 */
export function envDepuis(args: string[], racine: string, cwd: string): string[] {
  if (racine === cwd) return args
  return args.map(a => (a.startsWith(ENV_OPT) && !/^(?:[a-z]:)?[\\/]/i.test(a.slice(ENV_OPT.length)) ? `${ENV_OPT}${racine}/${a.slice(ENV_OPT.length)}` : a))
}

// ── Choix gardé ──────────────────────────────────────────────────────────

/** Le choix gardé du projet, s'il vaut encore : son appareil est parmi les candidats, et sa configuration parmi celles du projet. */
export function retrouveChoix(garde: MobileChoix | undefined, candidats: Appareil[], configs: ConfigLancement[]): Choix | undefined {
  const appareil = candidats.find(d => d.id === garde?.appareil)
  const config = configs.find(c => c.nom === garde?.config)
  if (!appareil || (configs.length > 0 && !config)) return undefined
  return { appareil, config }
}

/** Le choix à garder dans projet.verif.mobile. */
export const choixAGarder = (c: Choix, le: string): MobileChoix => ({
  ...(c.config ? { config: c.config.nom } : {}),
  appareil: c.appareil.id,
  nom: c.appareil.nom,
  plateforme: c.appareil.plateforme,
  le,
})

/** « staging sur SM A515F », ou « SM A515F » sans configuration. */
export const etiquetteChoix = (c: Choix): string => `${c.config ? `${c.config.nom} sur ` : ''}${c.appareil.nom}`

const plateformeRetenue = (app: MobileApp, garde: MobileChoix | undefined): Plateforme => garde?.plateforme ?? app.plateformes[0] ?? 'android'
const sourceGardee = (g: MobileChoix) => `choix gardé : ${g.config ? `${g.config} sur ` : ''}${g.nom}, le ${g.le.slice(0, 10)}`
const origineDe = (c: ConfigLancement | undefined) => (c ? `première configuration détectée : ${c.nom}, ${c.origine}` : 'aucune configuration de lancement : flutter run nu')

/** La commande retenue pour /revo-flow doctor : celle du choix gardé, sinon celle de la première configuration, avec d'où elle vient. */
export function commandeRetenue(app: MobileApp, l: Lancement, garde: MobileChoix | undefined): string {
  const config = l.configs.find(c => c.nom === garde?.config) ?? l.configs[0]
  const argv = ['flutter', 'run', '-d', garde?.appareil ?? '<appareil>', ...argsPour(config, plateformeRetenue(app, garde), l.schemas)]
  return `${argv.join(' ')} (${garde ? sourceGardee(garde) : origineDe(config)})`
}

// ── Lancement précoce ─────────────────────────────────────────────────────

const PREUVE_MOBILE = /preuve\s+mobile|appareil|[ée]mulateur|simulateur|t[ée]l[ée]phone|\bA51\b|iphone|\bandroid\b|\bios\b|mcp__revo-flow__mobile/i

/** Un des textes (critères, tâches du vérificateur) parle-t-il de preuve mobile ? */
export const parlePreuveMobile = (textes: string[]): boolean => textes.some(t => PREUVE_MOBILE.test(t))

const FINIS = new Set(['done', 'failed', 'blocked'])

/**
 * La question de lancement part-elle tôt (v3.15) ? Le vérificateur attend son tour, tous les autres agents ont fini, et un critère ou
 * une tâche du vérificateur parle de preuve mobile.
 */
export function lancementPrecoce(agents: Pick<FlowAgent, 'subagentType' | 'status' | 'tasks'>[], criteres: string[]): boolean {
  const verificateurs = agents.filter(isVerifier)
  const autresFinis = agents.every(a => isVerifier(a) || FINIS.has(a.status))
  return autresFinis && verificateurs.some(a => a.status === 'waiting') && parlePreuveMobile([...criteres, ...verificateurs.flatMap(a => a.tasks.map(t => t.title))])
}
