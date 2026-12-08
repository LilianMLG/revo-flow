/**
 * Les tests moins longs (v3.16) : deux gardes sur les commandes de tests lancées par Claude.
 * - commandeTests reconnaît une commande de tests (flutter test, dart test, npm test, vitest, jest, bun test…) et dit si elle est
 *   « large » : aucun fichier de test nommé, ou un dossier, un motif, un filtre. refusTests en tire le refus d'un sous-agent pendant un
 *   flow vérifié : la porte lance les tests liés une seule fois, à la fin.
 * - Le verrou machine : une seule commande de tests à la fois sur la machine, toutes sessions confondues (fichier
 *   ~/.claude/revo-flow/tmp/tests.lock, propriétaire et battement). Un verrou abandonné (battement trop vieux, délai dépassé, ou
 *   détenteur de cette session qui n'existe plus) est repris ; au-delà de l'attente maximale, la prise échoue.
 * Logique pure, sans aucune référence à `$` : register.tsx (hook tool.call) et la porte (verif/porte.ts) donnent un VerrouIo.
 * Les commandes sont découpées par segments() de merge.ts ; sh -c, bash -c sont suivis. Au mieux : une commande détournée passe.
 */
import { normalizePath } from './cache/store'
import { fmtDuration } from './lib'
import { debutCommande, programme, segments } from './merge'

// ── Détection ────────────────────────────────────────────────────────────

/** Une commande de tests reconnue : le runner (« flutter test », « vitest »…), large ou non, et la commande abrégée. */
export type CommandeTests = { runner: string; large: boolean; commande: string }
type Shell = 'bash' | 'powershell'
type Lance = { nom: string; args: string[] }

/** Un fichier de test nommé : *_test.dart, *.test.ts|tsx|js|mjs|cjs, *.spec.* (suffixe :ligne permis). */
const FICHIER_TEST = /(?:_test\.dart|\.(?:test|spec)\.[cm]?[jt]sx?)$/i
export const estFichierTest = (mot: string) => FICHIER_TEST.test(mot.replace(/:\d+(?::\d+)?$/, ''))

/** Les options des runners qui prennent une valeur séparée : leur valeur n'est ni un fichier ni un dossier. */
const AVEC_VALEUR = new Set([
  '--plain-name', '--name', '-n', '-N', '-t', '--tags', '-x', '--exclude-tags', '-j', '--concurrency', '-r', '--reporter', '--file-reporter',
  '--dart-define', '--dart-define-from-file', '--flavor', '-d', '--device-id', '--coverage-path', '--total-shards', '--shard-index', '-p',
  '--platform', '--timeout', '--testNamePattern', '--testPathPattern', '--config', '-c', '--project', '--shard', '--outputFile',
  '--maxWorkers', '--environment', '--root', '--dir', '--seed', '--test-name-pattern', '--preload', '--filter', '-F', '-C', '--prefix',
  '--cwd', '--workspace',
])

/** Les mots qui ne sont pas des options (ni la valeur d'une option de AVEC_VALEUR) ; « -- » est sauté. */
function positionnels(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const m = args[i]!
    if (m === '--') continue
    if (!m.startsWith('-') || m === '-') out.push(m)
    else if (AVEC_VALEUR.has(m)) i++
  }
  return out
}

/** Un mot qui vise plus qu'un fichier : un motif (* ?), un dossier (sans extension, ou « / » final) ou un filtre de nom. */
function vise(mot: string): boolean {
  if (/[*?]/.test(mot)) return true
  if (estFichierTest(mot)) return false
  if (/[\\/]$/.test(mot)) return true
  const nom = mot.split(/[\\/]/).pop() ?? ''
  return !/\.[A-Za-z0-9]+$/.test(nom) && !/^\d+$/.test(nom)
}

/** Large : aucun fichier de test nommé, ou un argument qui vise plus qu'un fichier de test. */
export function argsLarges(args: string[]): boolean {
  const pos = positionnels(args)
  return !pos.some(estFichierTest) || pos.some(vise)
}

/** Le premier mot qui n'est pas une option (et l'indice qui le suit), en sautant la valeur des options de AVEC_VALEUR. */
function premierMot(mots: string[]): { mot: string | undefined; reste: string[] } {
  let i = 0
  while (i < mots.length && mots[i]!.startsWith('-')) i += AVEC_VALEUR.has(mots[i]!) ? 2 : 1
  return { mot: mots[i], reste: mots.slice(i + 1) }
}

/** vitest et jest : la sous-commande run, watch ou related de vitest est sautée. */
function outilJs(nom: string, args: string[]): Lance {
  const sous = nom === 'vitest' && ['run', 'watch', 'dev', 'related'].includes(args[0] ?? '')
  return { nom, args: sous ? args.slice(1) : args }
}

/** Ce que lance npx, bunx, pnpm exec, yarn dlx… : vitest ou jest seulement. */
function lanceParExec(mots: string[]): Lance | undefined {
  const { mot, reste } = premierMot(mots)
  const nom = programme(mot ?? '')
  return nom === 'vitest' || nom === 'jest' ? outilJs(nom, reste) : undefined
}

/** npm, yarn, pnpm, bun : le script test (test, t, run test, run test:unit), ou exec / dlx / x d'un runner. */
function lanceParGestionnaire(p: string, mots: string[]): Lance | undefined {
  const { mot, reste } = premierMot(mots)
  if (mot === 'test' || (mot === 't' && p === 'npm')) return { nom: `${p} test`, args: reste }
  if (mot === 'run' || mot === 'run-script') return /^test(?::|$)/.test(reste[0] ?? '') ? { nom: `${p} run ${reste[0]}`, args: reste.slice(1) } : undefined
  if (mot === 'exec' || mot === 'dlx' || mot === 'x') return lanceParExec(reste)
  return mot === 'vitest' || mot === 'jest' ? outilJs(mot, reste) : undefined
}

const GESTIONNAIRES = new Set(['npm', 'yarn', 'pnpm', 'bun'])
const LANCEURS = new Set(['npx', 'bunx', 'pnpx'])

/** Le runner de tests d'un segment (après les affectations et enveloppes), ou undefined. fvm flutter test est suivi. */
function lance(mots: string[]): Lance | undefined {
  const i = debutCommande(mots)
  const p = programme(mots[i] ?? '')
  const reste = mots.slice(i + 1)
  if (p === 'fvm') return lance(reste)
  if (p === 'flutter' || p === 'dart') return reste[0] === 'test' ? { nom: `${p} test`, args: reste.slice(1) } : undefined
  if (p === 'vitest' || p === 'jest') return outilJs(p, reste)
  if (LANCEURS.has(p)) return lanceParExec(reste)
  return GESTIONNAIRES.has(p) ? lanceParGestionnaire(p, reste) : undefined
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell'])
const OPTION_C = /^-\w*c$|^-command$/i
const PROFONDEUR_MAX = 3

/** La commande que le segment fait exécuter par sh -c, bash -lc, pwsh -Command, ou cmd /c (le reste de la ligne). */
function argumentShell(mots: string[]): string | undefined {
  const i = debutCommande(mots)
  const p = programme(mots[i] ?? '')
  if (p === 'cmd') {
    const k = mots.findIndex((m, n) => n > i && /^\/[ck]$/i.test(m))
    return k > 0 ? mots.slice(k + 1).join(' ') || undefined : undefined
  }
  if (!SHELLS.has(p)) return undefined
  const k = mots.findIndex((m, n) => n > i && OPTION_C.test(m))
  return k > 0 ? mots[k + 1] : undefined
}

/** Les runners de tests de la commande et de ce qu'elle fait exécuter (sh -c), jusqu'à PROFONDEUR_MAX. */
function lances(command: string, shell: Shell, profondeur = 0): Lance[] {
  if (profondeur > PROFONDEUR_MAX) return []
  const segs = segments(command, shell)
  const directs = segs.map(lance).filter((x): x is Lance => !!x)
  const internes = segs.map(argumentShell).filter((x): x is string => !!x)
  return [...directs, ...internes.flatMap(x => lances(x, shell, profondeur + 1))]
}

/** La commande abrégée, pour un message ou le propriétaire du verrou. */
export const abrege = (command: string, max = 80) => {
  const s = command.replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/** La commande de tests d'une commande Bash ou PowerShell (large si l'un de ses runners l'est), ou undefined. Ne lève jamais. */
export function commandeTests(command: string, shell: Shell = 'bash'): CommandeTests | undefined {
  try {
    const ls = command ? lances(command, shell) : []
    if (!ls.length) return undefined
    return { runner: ls[0]!.nom, large: ls.some(l => argsLarges(l.args)), commande: abrege(command) }
  } catch {
    return undefined
  }
}

/**
 * Le refus d'une commande de tests large, pour un sous-agent (ni vérificateur ni Explore) pendant un flow dont la porte est active ;
 * undefined sinon (orchestrateur, hors flow, porte off, fichiers de test nommés).
 */
export function refusTests(t: CommandeTests | undefined, ctx: { sousAgent: boolean; porteActive: boolean }): string | undefined {
  if (!t?.large || !ctx.sousAgent || !ctx.porteActive) return undefined
  return `revo-flow : « ${t.commande} » lance des tests larges (un dossier ou toute la suite), refusé à un sous-agent pendant le flow. La porte lancera les tests liés une seule fois, à la fin. Tu peux lancer, nommément, les fichiers de test que tu écris ou modifies (ex. flutter test test/x_test.dart, npx vitest run src/x.test.ts).`
}

// ── Verrou machine ───────────────────────────────────────────────────────

/** L'attente maximale d'une prise du verrou, avant le refus. */
export const VERROU_ATTENTE_MAX_MS = 10 * 60_000
/** Entre deux essais de prise. */
export const VERROU_PAUSE_MS = 3_000
/** Le détenteur rafraîchit son horodatage à ce rythme… */
export const VERROU_BATTEMENT_MS = 20_000
/** … et un horodatage plus vieux que ça veut dire qu'il est mort. */
export const VERROU_PERIME_MS = 90_000
/** Au-delà de sa durée annoncée, plus cette marge, un détenteur est repris même s'il bat encore. */
export const VERROU_MARGE_MS = 60_000

/** Le fichier du verrou, sous le dossier du mod. */
export const verrouChemin = (home: string) => `${normalizePath(home).replace(/\/+$/, '')}/.claude/revo-flow/tmp/tests.lock`

/** Une pause hors du budget du hook : un processus qui dort (le temps d'un appel $ ne compte pas). */
export const pauseArgv = (ms: number, windows: boolean): string[] =>
  windows ? ['powershell', '-NoProfile', '-Command', `Start-Sleep -Milliseconds ${Math.round(ms)}`] : ['sleep', String(Math.max(0, ms) / 1000)]

/** La marge laissée au hook quand la pause retombe sur son propre budget. */
export const VERROU_MARGE_BUDGET_MS = 2_000

/**
 * Les moyens d'une pause : processus (true s'il a dormi), sinon dormir dans ce qui reste du budget (reste, Infinity sans compteur).
 * etat.sansProcessus : après un premier échec, le processus n'est plus essayé pour cette prise.
 */
export type PauseMoyens = { processus(ms: number): Promise<boolean>; dormir?(ms: number): Promise<void>; reste?(): number; etat: { sansProcessus?: boolean } }

/** Une pause : le processus qui dort, sinon une tranche de dormir qui tient dans le budget. Rend les ms dormies, 0 si impossible. */
export async function pauseAvecRepli(ms: number, m: PauseMoyens): Promise<number> {
  if (!m.etat.sansProcessus) {
    if (await m.processus(ms).catch(() => false)) return ms
    m.etat.sansProcessus = true
  }
  const tranche = Math.min(ms, (m.reste?.() ?? 0) - VERROU_MARGE_BUDGET_MS)
  if (!m.dormir || !(tranche > 0)) return 0
  await m.dormir(tranche)
  return tranche
}

/**
 * Ce que le verrou demande au moteur. lire : le texte du fichier, undefined s'il manque ; pause : les ms dormies (0 : pause impossible) ;
 * chaque : un battement, rend son arrêt ; alea : un nombre dans [0, 1[ (Math.random par défaut).
 */
export type VerrouIo = {
  lire(): Promise<string | undefined>
  ecrire(text: string): Promise<void>
  maintenant(): Promise<number>
  pause(ms: number): Promise<number>
  chaque?(ms: number, fn: () => void): () => void
  alea?(): number
  /** L'appel a été interrompu : on cesse d'attendre. */
  arrete?(): boolean
}

/** Le détenteur écrit dans le fichier : son jeton, son instance du mod, qui et quoi, depuis quand, son dernier battement, sa limite. */
export type Detenteur = { jeton: string; instance: string; acteur: string; projet?: string; commande: string; depuis: number; vu: number; jusqua: number; bat: boolean }
/** Ce que demande un preneur : qui, quoi, combien de temps au plus ; sansFin : ni battement ni relâche (commande en arrière-plan). */
export type DemandeVerrou = { acteur: string; projet?: string; commande: string; dureeMs: number; sansFin?: boolean }
/** Une prise échouée : qui tient le verrou, combien on a attendu ; pauseImpossible : on ne pouvait pas attendre du tout. */
export type PriseRatee = { ok: false; detenteur?: Detenteur; attenduMs: number; pauseImpossible?: boolean }
export type PriseVerrou = { ok: true; relacher(): Promise<void> } | PriseRatee

/** Après l'écriture, une pause aléatoire entre ces bornes avant de relire : deux prises simultanées ne gardent que la dernière écriture. */
export const VERROU_CONFIRME_MIN_MS = 100
export const VERROU_CONFIRME_MAX_MS = 400

/** Cette instance du mod (une par session) et ses prises en cours : un verrou à son nom sans prise en cours est abandonné. */
export const INSTANCE = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const actifs = new Set<string>()
let compteur = 0

/** Le détenteur lu dans le fichier ; undefined si vide, illisible ou incomplet (le verrou est alors libre). */
export function lireDetenteur(text: string | undefined): Detenteur | undefined {
  try {
    const d = text ? (JSON.parse(text) as Partial<Detenteur>) : undefined
    const ok = d && typeof d.jeton === 'string' && typeof d.instance === 'string' && [d.depuis, d.vu, d.jusqua].every(n => typeof n === 'number')
    return ok ? (d as Detenteur) : undefined
  } catch {
    return undefined
  }
}

/** Le verrou est-il libre : personne, un détenteur de cette instance sans prise en cours, un battement trop vieux, une limite passée ? */
export function verrouLibre(d: Detenteur | undefined, now: number, instance = INSTANCE): boolean {
  if (!d) return true
  if (d.instance === instance && !actifs.has(d.jeton)) return true
  return now > d.jusqua || (d.bat && now - d.vu > VERROU_PERIME_MS)
}

/** Réécrit le détenteur (battement) s'il est toujours à ce jeton. */
async function rafraichir(io: VerrouIo, jeton: string): Promise<void> {
  const d = lireDetenteur(await io.lire())
  if (d?.jeton === jeton) await io.ecrire(JSON.stringify({ ...d, vu: await io.maintenant() }))
}

/** La prise tenue : le battement part, relacher l'arrête et libère le fichier s'il est toujours à nous. */
function tenir(io: VerrouIo, d: Detenteur): PriseVerrou {
  if (!d.bat) return { ok: true, relacher: async () => undefined }
  const stop = io.chaque?.(VERROU_BATTEMENT_MS, () => void rafraichir(io, d.jeton).catch(() => undefined))
  return {
    ok: true,
    relacher: async () => {
      stop?.()
      actifs.delete(d.jeton)
      if (lireDetenteur(await io.lire().catch(() => undefined))?.jeton === d.jeton) await io.ecrire('').catch(() => undefined)
    },
  }
}

/** Le détenteur qu'écrit ce preneur. */
function nouveau(demande: DemandeVerrou, now: number): Detenteur {
  return {
    jeton: `${INSTANCE}-${++compteur}`,
    instance: INSTANCE,
    acteur: demande.acteur,
    ...(demande.projet ? { projet: demande.projet } : {}),
    commande: abrege(demande.commande, 60),
    depuis: now,
    vu: now,
    jusqua: now + Math.max(0, demande.dureeMs) + VERROU_MARGE_MS,
    bat: !demande.sansFin,
  }
}

/**
 * Un essai : si le verrou est libre, écrit notre détenteur, attend un court délai aléatoire et relit ; il n'est pris que s'il est
 * toujours à nous. Le jeton est actif dès l'écriture : une prise voisine de la même session ne le tient pas pour abandonné.
 */
async function essai(io: VerrouIo, demande: DemandeVerrou, now: number): Promise<{ pris?: Detenteur; detenteur?: Detenteur }> {
  const d = lireDetenteur(await io.lire())
  if (!verrouLibre(d, now)) return { detenteur: d }
  const moi = nouveau(demande, now)
  actifs.add(moi.jeton)
  await io.ecrire(JSON.stringify(moi))
  const alea = Math.min(Math.max(io.alea?.() ?? Math.random(), 0), 1)
  await io.pause(Math.round(VERROU_CONFIRME_MIN_MS + alea * (VERROU_CONFIRME_MAX_MS - VERROU_CONFIRME_MIN_MS)))
  const relu = lireDetenteur(await io.lire())
  if (relu?.jeton === moi.jeton) return { pris: moi }
  actifs.delete(moi.jeton)
  return { detenteur: relu }
}

/**
 * Prend le verrou des tests, en attendant au plus attenteMaxMs (le temps compté au plus grand du temps écoulé et des pauses faites) ;
 * échoue au-delà, si l'appel est interrompu, ou tout de suite si aucune pause n'est possible (pauseImpossible).
 */
export async function prendreVerrou(io: VerrouIo, demande: DemandeVerrou, attenteMaxMs = VERROU_ATTENTE_MAX_MS): Promise<PriseVerrou> {
  const t0 = await io.maintenant()
  let dormi = 0
  for (;;) {
    const now = await io.maintenant()
    const r = await essai(io, demande, now)
    if (r.pris) return tenir(io, r.pris)
    const attenduMs = Math.max(now - t0, dormi)
    if (attenduMs >= attenteMaxMs || io.arrete?.()) return { ok: false, detenteur: r.detenteur, attenduMs }
    const ms = await io.pause(VERROU_PAUSE_MS)
    if (!(ms > 0)) return { ok: false, detenteur: r.detenteur, attenduMs, pauseImpossible: true }
    dormi += ms
  }
}

/** Le refus d'une prise échouée : qui tient le verrou, depuis quand ; ou pourquoi on ne pouvait pas l'attendre. */
export function refusVerrou(p: Omit<PriseRatee, 'ok'>, now: number): string {
  const d = p.detenteur
  const qui = d ? `${d.acteur}${d.projet ? ` (${d.projet})` : ''}, « ${d.commande} », depuis ${fmtDuration(now - d.depuis)}` : 'un détenteur illisible'
  if (p.pauseImpossible) return `revo-flow : un autre lancement de tests tourne : ${qui}. revo-flow ne peut pas l'attendre ici (la pause par un processus « sleep » a échoué et le hook n'a plus de budget pour dormir). Relance quand il aura fini.`
  return `revo-flow : un autre lancement de tests tourne : ${qui}. Une seule commande de tests à la fois sur la machine ; attendu ${fmtDuration(p.attenduMs)}. Relance quand il aura fini.`
}
