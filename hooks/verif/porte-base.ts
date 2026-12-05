// La porte du flow : ses types, les accès au moteur (PorteCx) et les briques partagées par la vérification (porte.ts) et les preuves
// à l'exécution (web-flux.ts, mobile-flux.ts). Pas de `$` ici : le moteur ne suit `$` que dans le fichier qui le reçoit, jamais à
// travers un import. register.tsx construit donc un PorteCx (porteCxOf) dont chaque méthode appelle $ ou lit l'état du module.
import type { EngineInterface } from 'claude-code'

import type { Entry, Flow, VerifFlow } from '../../types'
import type {
  Appareil,
  Critere,
  CritereVerdict,
  MobileApp,
  MobileEtat,
  ProjetVerif,
  TestGele,
  Triche,
  VerifCommande,
  VerifMode,
  VerifResultat,
  VerifView,
  VerifVue,
  WebEtat,
  WebServeur,
} from '../../types/verif'
import type { Graph } from '../../types/cache'
import { normalizePath, type ProjectRef } from '../cache/store'
import type { Avale } from '../erreurs'
import type { VerifIo } from './runner'
import { withoutCrap } from './detect'
import { sansAnsi } from './web'

/** Les options du plugin que lit la porte : l'objet opts de register.tsx lui-même (mêmes valeurs, même référence). */
type $ = EngineInterface

export type PorteOpts = {
  verif: VerifMode
  crap: boolean
  web: 'extension' | 'devtools' | 'off'
  mobile: 'appareil' | 'mcp' | 'off'
  architecture: boolean
}

/** La façon dont une réponse est venue : de l'utilisateur, du repli sans personne à qui demander, ou du repli dialogue fermé. */
export type Comment = 'utilisateur' | 'headless' | 'ferme'

/**
 * Ce que la porte demande au moteur et à l'état de register.tsx. Les méthodes du moteur ne lèvent que comme $ ; gate, statut et serial
 * lisent ou changent les variables du module register.tsx ; vue et persiste écrivent les atoms verif et verifFlow.
 */
export type PorteCx = {
  run: $['process']['run']
  spawn: $['process']['spawn']
  /** git dans la racine, sans jamais lever : la sortie, ou '' en cas d'échec. */
  git(racine: string, args: string[], stdin?: string): Promise<string>
  fs: {
    read(path: string): Promise<string>
    write(path: string, text: string): Promise<void>
    exists(path: string): Promise<boolean>
    list(dir: string): Promise<string[]>
  }
  now(): Promise<number>
  after: $['clock']['after']
  isWindows(): Promise<boolean>
  /** Le dossier personnel de l'utilisateur, s'il est connu. */
  home(): Promise<string | undefined>
  /** REVO_WEB_LOGIN est-elle définie (jamais sa valeur) ? */
  webLogin(): Promise<boolean>
  askHow(question: string, options: string[], fallback: { headless: string; dismissed: string }): Promise<{ answer: string; how: Comment }>
  /** Garde la trace d'une erreur avalée par un `.catch` (doctor la montre) ; rend undefined, ou le repli. */
  avale: Avale
  toast: $['ui']['toast']
  agents: $['agent']['list']
  agentFini(status: string): boolean
  openVerif(): Promise<void>
  opts: PorteOpts
  gate(): Gate | undefined
  setGate(g: Gate | undefined): void
  /** La ligne d'état d'une commande de vérification : posée sous le prompt si elle change. */
  statut(line: string | undefined): void
  /** Fin de porte : la ligne de la commande est oubliée, la suivante sera reposée par le tic. */
  finStatut(): void
  /** La ligne de la commande est oubliée, sans toucher à ce qui est affiché. */
  effaceStatut(): void
  serial<T>(fn: () => Promise<T>): Promise<T>
  vue(change: (v: VerifView | null) => VerifView | null): Promise<unknown>
  lireVue(): Promise<VerifView | null>
  persiste(change: () => VerifFlow | null): Promise<unknown>
  lirePersiste(): Promise<VerifFlow | null>
  flow(): Promise<Flow | null>
  entrees(): Promise<Entry[]>
  graphe(cle: string): Graph | undefined
  graphOf(ref: ProjectRef, opt?: { build?: boolean; force?: boolean }): Promise<Graph | null>
  saveVerif(ref: ProjectRef, change: (v: ProjetVerif | undefined) => ProjetVerif): Promise<void>
  flowRef(): ProjectRef | undefined
  setFlowRef(ref: ProjectRef | undefined): void
  resolveProject(): Promise<ProjectRef | undefined>
  hasVerifier(): boolean
  whoIs(flow: Flow, agentId: string | undefined): string | undefined
  verifierAgents: Set<string>
  pendingVerifiers: Set<string>
}

/** Une commande au plus 10 min : la limite de $.process.run (cc:3591). */
const RUN_MAX_MS = 600_000

/** Les petits utilitaires de texte (hooks/util.ts), repris ici pour porte.ts, web-flux.ts et mobile-flux.ts. */
export { errText, plural, relTo, text, texts } from '../util'

/**
 * La porte du flow courant, en mémoire : promesses (base, porte en cours) et décisions. Ce qui doit survivre à un
 * rechargement du mod (gel, critères, tentatives) est recopié dans l'atom verifFlow (persistVerif) ; la base en cours,
 * elle, est perdue (base absente : les erreurs sont « nouvelle ? »).
 */
export type Gate = {
  flowId: string
  /** Le mode de ce flow : celui de l'option, observer (confirmé sans personne à qui demander) ou off (pas de vérification). */
  mode: VerifMode
  ref: ProjectRef
  /** Le commit de départ : la base de référence et le diff du flow s'y rattachent. */
  commit: string
  /** Les commandes proposées en attente de confirmation (Ajuster) : la question revient après `verif commandes`. */
  proposees?: { commandes: VerifCommande[]; pieges: string[]; hashes: Record<string, string> }
  /** Les chemins déjà modifiés (git status) au lancement : hors de la portée tant que le flow n'y touche pas. */
  saleAuDepart: Set<string>
  /** Tout ce que git status voyait au lancement, suppressions et sources de renommage comprises (la livraison s'y compare). */
  departComplet: Set<string>
  /** La porte a été restaurée après un rechargement du mod : departComplet est perdu (vide), le rapport ne s'y compare pas. */
  departInconnu?: true
  base?: Promise<void>
  baseEnCours?: boolean
  /** Un fichier a été modifié pendant que la base tournait : elle n'est pas gardée (elle compterait des erreurs du flow comme préexistantes). */
  baseSalie?: boolean
  /** Le compteur des modifications du flow (Edit, Write, Bash qui écrit) : une porte n'est réutilisée que s'il n'a pas bougé. */
  seq: number
  porte?: { seq: number; promesse: Promise<VerifResultat | undefined>; fini: boolean }
  dernier?: VerifResultat
  /** Les block rendus sur la porte de fin. */
  blocks: number
  /** Les tentatives accordées au-delà du plafond (« Une tentative de plus »). */
  encore: number
  /** Les fins de tour consécutives relancées par un block (stop_hook_active) : un garde-fou contre une boucle. */
  relances: number
  /** Les portes de fin évaluées (fins de tour de l'orchestrateur en conclusion). */
  portes: number
  premierRouge?: boolean
  /** Temps cumulé des portes globales du flow. */
  dureeMs: number
  /** La porte est levée : terminer non vérifié, sur décision de l'utilisateur ou sans personne à qui demander. */
  libre?: boolean
  /** Fini rouge sur décision de l'utilisateur (exception ou plafond). */
  accepte?: boolean
  /** revo-flow a planté pendant la dernière porte : elle s'est ouverte. */
  erreur?: boolean
  gel: TestGele[]
  /** Les tests gelés modifiés hors outil (Bash…), avec la réponse de l'utilisateur. */
  gelesModifies: { p: string; par: string; decision?: 'accepte' | 'refuse' }[]
  triches: Triche[]
  /** Ce que la dernière porte n'a pas vu (v3.14, vuePorte) : aveugle, ou rien à vérifier ; absent quand elle a vu un fichier du flow. */
  vue?: VerifVue
  /** Les réponses de l'utilisateur sur les triches, par « motif|fichier » : bloquantes à la porte, signalées sur une exception (v3.14). */
  decisions: Map<string, 'accepte' | 'refuse'>
  criteres: Critere[]
  verdicts?: CritereVerdict[]
  /** La revue d'architecture (v3.2) : le verdict ARCHI du vérificateur, au compteur de modifications où il a été rendu. */
  archi?: { verdict: 'ok' | 'ko' | 'non-verifiable'; preuve: string; seq: number }
  /** Les block rendus pour la revue d'architecture (plafond comme la porte). */
  archiBlocks?: number
  /** Terminé sans revue d'architecture, sur décision de l'utilisateur. */
  archiPassee?: boolean
  /** Mode léger (plan d'un seul agent, 1 ou 2 fichiers, sans critère) : la porte suffit, la revue d'architecture n'est pas exigée. */
  leger?: boolean
  /** Le compteur de modifications au moment des derniers verdicts du vérificateur : un ko rendu avant une correction est à rejuger. */
  verdictsSeq?: number
  /** Les block rendus pour des critères ko (v3.6, plafond comme la porte). */
  criteresBlocks?: number
  /** Terminé malgré des critères ko, sur décision de l'utilisateur ou sans personne à qui demander. */
  criteresPasses?: boolean
  /** Les relances de la porte demandées par l'utilisateur après une panne (MAX_RELANCES_PANNE au plus). */
  relancesPanne?: number
  /** Le repli de la porte de fin (v3.10, porteRepli) a relancé l'orchestrateur à la conclusion précédente : comme stop_hook_active. */
  repli?: boolean
  /** La preuve web (v3) : le serveur de dev demandé par le vérificateur ; absente tant qu'il ne l'a pas demandé. */
  web?: GateWeb
  /** La preuve mobile (v3.1) : l'app lancée sur un appareil à la demande du vérificateur ; absente tant qu'il ne l'a pas demandée. */
  mobile?: GateMobile
  /**
   * Le worktree voisin du même dépôt où le flow écrit (v3.15, flux/worktree-io.ts) : la racine du projet dans ce worktree. La porte y
   * lance ses commandes et y lit ses fichiers et son diff ; absent : la racine.
   */
  worktree?: string | undefined
}

/** Le dossier où la porte travaille : le worktree du flow, sinon la racine du projet. */
export const racineDe = (g: Pick<Gate, 'ref' | 'worktree'>): string => g.worktree ?? g.ref.racine

/** Les chemins sales au lancement : ceux de la racine ; dans un worktree, inconnus (il a pu naître pendant le flow) : aucun. */
export const saleDe = (g: Pick<Gate, 'saleAuDepart' | 'worktree'>): Set<string> => (g.worktree ? new Set() : g.saleAuDepart)

/** Ce que git status voyait au lancement : dans un worktree, rien (même raison que saleDe). */
export const departDe = (g: Pick<Gate, 'departComplet' | 'worktree'>): Set<string> => (g.worktree ? new Set() : g.departComplet)

/**
 * L'app de la preuve mobile : app détectée, appareil accordé, etat (demarrage = émulateur, installation = build et pose, pret = à l'écran) ;
 * sortie = la fin de ce que `flutter run` (ou expo, react-native) a écrit (8 000 caractères) ; attente et enCours comme GateWeb ; stop
 * arrête l'app lancée par revo-flow ; emulateur = l'émulateur ou simulateur que revo-flow a démarré (éteint en fin de flow), stopEmulateur
 * ferme son processus quand il en a un ; vmService = l'URL du VM Service Dart annoncée ; prises = numéros de capture déjà donnés ;
 * config = le nom de la configuration de lancement essayée (« staging », v3.15).
 */
export type GateMobile = {
  app?: MobileApp
  appareil?: Appareil
  etat: MobileEtat
  captures: string[]
  sortie: string
  note?: string
  commande?: string
  attente?: Promise<void>
  enCours?: boolean
  stop?: () => Promise<void>
  emulateur?: Appareil
  stopEmulateur?: () => Promise<void>
  vmService?: string
  prises?: number
  config?: string | undefined
}

/**
 * Le serveur de dev de la preuve web : etat et url suivent son démarrage ; existant = déjà en marche (revo-flow ne l'arrête pas) ;
 * sortie = la fin de ce qu'il a écrit (8 000 caractères) ; attente = la dernière demande (un second appel l'attend), enCours tant
 * qu'elle n'a pas rendu ; stop arrête ce que revo-flow a lancé, jamais un serveur existant ; commande = celle de la vue restaurée
 * après un rechargement du mod (le serveur détecté est perdu) ; prises = les numéros de capture déjà donnés.
 */
export type GateWeb = {
  serveur?: WebServeur
  etat: WebEtat
  url?: string
  existant?: boolean
  captures: string[]
  sortie: string
  note?: string
  commande?: string
  attente?: Promise<void>
  enCours?: boolean
  stop?: () => Promise<void>
  prises?: number
}

/** projet.verif d'un graphe ; option « crap » coupée, sans la commande crap ni les flags de couverture (confirmées avant le changement d'option). */
export const verifOfGraph = (v: ProjetVerif | undefined, crap: boolean): ProjetVerif | undefined => (v && !crap ? { ...v, commandes: withoutCrap(v.commandes) } : v)

/** Les commandes confirmées du projet, telles que le graphe gardé les porte. */
export const verifOf = (cx: PorteCx, g: Gate): ProjetVerif | undefined => verifOfGraph(cx.graphe(g.ref.cle)?.projet.verif, cx.opts.crap)

/** La vue de la porte, si elle est encore celle de ce flow (un flow remplacé ne touche plus à l'écran). */
export async function setView(cx: PorteCx, g: Gate, patch: Partial<VerifView>) {
  if (cx.gate() !== g) return
  await cx.vue(v => (v ? { ...v, ...patch } : v))
}

/** Le gel, les critères et les tentatives dans l'atom verifFlow : ils survivent à un rechargement du mod. */
export async function persistVerif(cx: PorteCx, g: Gate) {
  if (cx.gate() !== g) return
  await cx.persiste(() => ({
    flowId: g.flowId,
    mode: g.mode,
    commit: g.commit,
    gel: g.gel,
    criteres: g.criteres,
    blocks: g.blocks,
    portes: g.portes,
    ...(g.accepte ? { accepte: true } : {}),
    // Les critères jugés (v3.6) : sans eux, un critère ko ne bloquerait plus après un rechargement du mod.
    ...(g.verdicts ? { verdicts: g.verdicts } : {}),
    ...(g.criteresBlocks ? { criteresBlocks: g.criteresBlocks } : {}),
    ...(g.criteresPasses ? { criteresPasses: true } : {}),
    ...(g.relancesPanne ? { relancesPanne: g.relancesPanne } : {}),
  }))
}

/** Une question de la porte : affichée « en attente de votre réponse » dans le panneau tant qu'elle est ouverte. */
export async function askGate(cx: PorteCx, g: Gate, question: string, options: string[], fallback: { headless: string; dismissed: string }, waiting: string) {
  await setView(cx, g, { enAttente: waiting })
  try {
    return await cx.askHow(question, options, fallback)
  } finally {
    await setView(cx, g, { enAttente: undefined })
  }
}

/** Le dossier des sorties complètes : ~/.claude/revo-flow/verif (chaque flow dans son sous-dossier). */
export async function verifDir(cx: PorteCx): Promise<string | undefined> {
  const home = await cx.home()
  return home ? `${normalizePath(home)}/.claude/revo-flow/verif` : undefined
}

/**
 * Les accès du module de vérification au moteur, comme ioOf pour le cache : runner.ts ne reçoit jamais `$`. Un cwd relatif
 * est pris sous la racine ; une commande dure 10 min au plus ; remove ne supprime que sous ~/.claude/revo-flow/verif.
 */
export async function verifIoOf(cx: PorteCx, g: Gate): Promise<VerifIo> {
  const os = (await cx.isWindows()) ? 'windows' : 'posix'
  const racine = normalizePath(racineDe(g))
  const parent = (await verifDir(cx)) ?? `${racine}/.revo-flow-verif`
  return {
    run: async (argv, init) => {
      const r = await cx.run(argv, { cwd: sousRacine(racine, init.cwd), timeoutMs: Math.max(1000, Math.min(RUN_MAX_MS, init.timeoutMs)) })
      return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr }
    },
    write: (path, text) => cx.fs.write(path, text),
    read: path => cx.fs.read(path),
    // Le fichier au commit de départ (score CRAP) : undefined s'il n'y était pas (ou si git échoue).
    show: async (commit, rel) => (await cx.git(racine, ['show', `${commit}:${normalizePath(rel).replace(/^\.\//, '')}`])) || undefined,
    list: dir => cx.fs.list(dir),
    remove: suppression(cx, parent, os),
    now: () => cx.now(),
    os,
    racine,
    sorties: `${parent}/${outputsName(g.flowId)}`,
  }
}

/** Un cwd de commande : vide → la racine ; relatif → sous la racine ; absolu → tel quel. */
const sousRacine = (racine: string, cwd: string) => (!cwd ? racine : /^([a-z]:)?[\\/]/i.test(cwd) ? cwd : `${racine}/${normalizePath(cwd)}`)

/** La suppression d'un dossier de sorties : seulement sous ~/.claude/revo-flow/verif (parent), jamais ailleurs. */
function suppression(cx: PorteCx, parent: string, os: 'windows' | 'posix'): (path: string) => Promise<void> {
  return async path => {
    const p = normalizePath(path)
    if (!p.startsWith(`${parent}/`) || p.includes('/../')) return
    const argv = os === 'windows' ? ['cmd', '/c', 'rmdir', '/s', '/q', p.replace(/\//g, '\\')] : ['rm', '-rf', p]
    await cx.run(argv, { timeoutMs: 10_000 }).catch(cx.avale('porte.nettoyage'))
  }
}

/**
 * Le dossier des sorties d'un flow : la date en tête (20261025T091500-<flow>), car purgeOutputs garde les derniers dans l'ordre
 * alphabétique des noms.
 */
function outputsName(flowId: string): string {
  const at = Number(flowId)
  const stamp = Number.isFinite(at) && at > 0 ? new Date(at).toISOString().replace(/[-:]/g, '').slice(0, 15) : '00000000T000000'
  return `${stamp}-${flowId}`
}

/** Les états d'une preuve à l'exécution (web ou mobile) qui n'ont rien à arrêter : ni demandée, refusée, restée sans réponse, en erreur. */
export const PREUVE_CLOSE = new Set<string>(['non-demande', 'refuse', 'ferme', 'erreur'])

/** L'itérateur de ce que rend $.process.spawn : un itérable asynchrone, ou déjà un itérateur. */
export function iteratorOf(proc: unknown): AsyncIterator<unknown> | undefined {
  if (!proc || (typeof proc !== 'object' && typeof proc !== 'function')) return undefined
  const o = proc as { [Symbol.asyncIterator]?: () => AsyncIterator<unknown>; next?: unknown }
  if (typeof o[Symbol.asyncIterator] === 'function') return o[Symbol.asyncIterator]!()
  return typeof o.next === 'function' ? (o as AsyncIterator<unknown>) : undefined
}

/** Le texte d'un morceau de sortie de $.process.spawn : une chaîne, ou un objet dont text, data, chunk ou line est une chaîne ou des octets. */
export function chunkText(c: unknown): string {
  const decode = (v: unknown): string | undefined => {
    if (typeof v === 'string') return v
    if (v instanceof Uint8Array) {
      try {
        return new TextDecoder().decode(v)
      } catch {
        return ''
      }
    }
    return undefined
  }
  const direct = decode(c)
  if (direct !== undefined) return direct
  if (!c || typeof c !== 'object') return ''
  const o = c as Record<string, unknown>
  for (const k of ['text', 'data', 'chunk', 'line']) {
    const t = decode(o[k])
    if (t !== undefined) return k === 'line' && !t.endsWith('\n') ? `${t}\n` : t
  }
  return ''
}

/** La dernière ligne non vide d'une sortie, sans les codes de couleur ANSI. */
export function lastLine(out: string): string {
  const lines = sansAnsi(out)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
  return (lines.at(-1) ?? 'sans sortie').slice(0, 200)
}

/**
 * Une preuve à l'exécution non accordée (v3.6) : refuse sur « Pas cette fois » (ou une réponse libre) de l'utilisateur ; ferme quand la
 * question est restée sans réponse (dialogue fermé, ou personne à qui demander), avec la raison en note.
 */
export function noAnswer(how: 'utilisateur' | 'headless' | 'ferme'): { etat: 'refuse' | 'ferme'; note?: string } {
  if (how === 'utilisateur') return { etat: 'refuse' }
  return { etat: 'ferme', note: how === 'headless' ? 'personne à qui demander' : 'dialogue fermé' }
}

/** La clé du store de revo-flow où se compte le hook classic.Stop sauté par un autre plugin (v3.10) : /revo-flow doctor la lit. */
export const STOP_SAUTE_KEY = 'porte-stop-saute'

/** Les fins de flow où classic.Stop de revo-flow n'a pas tourné (un plugin géré l'a sauté) : combien, et la date ISO de la dernière. */
export type StopSaute = { fois: number; derniere?: string }

/** La valeur du store, relue sans confiance : { fois: 0 } si elle manque ou a une autre forme. */
export function readStopSaute(v: unknown): StopSaute {
  const x = (v ?? {}) as Partial<StopSaute>
  const fois = typeof x.fois === 'number' && x.fois > 0 ? Math.floor(x.fois) : 0
  return typeof x.derniere === 'string' && fois ? { fois, derniere: x.derniere } : { fois }
}

/** Un Stop sauté de plus, à la date `le` (ISO). */
export const noteStopSaute = (v: unknown, le: string): StopSaute => ({ fois: readStopSaute(v).fois + 1, derniere: le })
