// La preuve mobile (v3.1, docs/rd-v2/execution.md §3) : l'app Flutter, React Native ou Expo lancée sur un appareil pour le vérificateur,
// l'émulateur démarré au besoin, et l'outil mobile (capture, arbre, journal, gestes). Pas de `$` ici : tout passe par le PorteCx de register.tsx.
import type { Flow } from '../../types'
import type { Graph } from '../../types/cache'
import type { Appareil, MobileApp, MobileView, ProjetVerif } from '../../types/verif'
import { normalizePath, type ProjectRef } from '../cache/store'
import { PLUGIN, describeCall } from '../lib'
import {
  EMULATEUR_ATTENTE_MS,
  EMULATEUR_SONDE_MS,
  MOBILE_ATTENTE_MS,
  MOBILE_MANIFESTES,
  MOBILE_SONDES,
  appFailedFromOutput,
  appReadyFromOutput,
  bootedDevice,
  captureCommands,
  commandeMobile,
  condenseUiTree,
  countIssues,
  detectMobileApp,
  deviceLabel,
  frameworkLabel,
  gestureCommand,
  launchCommands,
  listCommands,
  logCommand,
  mergeDevices,
  rankDevices,
  runCommand,
  shutdownCommand,
  tailLines,
  treeCommands,
  type MobileDispo,
} from './mobile'
import {
  LANCEMENT_FICHIERS,
  argsPour,
  choixAGarder,
  commandeRetenue,
  envDepuis,
  envDuFlavor,
  etiquetteChoix,
  flavorsDe,
  lancementPrecoce,
  lancementsDe,
  retrouveChoix,
  schemasDe,
  type Choix,
  type ConfigLancement,
  type Lancement,
} from './mobile-config'
import {
  PREUVE_CLOSE,
  askGate,
  chunkText,
  errText,
  iteratorOf,
  lastLine,
  noAnswer,
  setView,
  text,
  verifIoOf,
  type Comment,
  type Gate,
  type GateMobile,
  type PorteCx,
} from './porte-base'
import { adopteWorktree } from '../flux/worktree-io'
import { withShell } from './scope'

/** L'outil mobile de la preuve mobile (v3.1) : capture, arbre, journal, gestes, réservé au vérificateur. */
export const MOBILE_TOOL = `mcp__${PLUGIN}__mobile`

/** La sortie de l'app (flutter run, expo, react-native) gardée pour le journal et la dernière ligne quand elle meurt : 8 000 caractères. */
const MOBILE_SORTIE_MAX = 8000

/** Lignes du journal de l'app rendues au vérificateur. */
const JOURNAL_LIGNES = 40

/** La note d'une preuve mobile sans app détectée : la réponse au vérificateur le dit à part. */
const NO_MOBILE_APP = 'aucune app mobile détectée'

/**
 * L'état de la preuve mobile relu après un await : une annulation (arrêt, fin de flow) a pu le changer entre-temps, ce que le
 * rétrécissement de TypeScript sur `m.etat` ignore.
 */
const etatRelu = (m: GateMobile): GateMobile['etat'] => m.etat

/** La preuve mobile de la porte, créée à la première demande. */
function mobileOf(g: Gate): GateMobile {
  if (!g.mobile) g.mobile = { etat: 'non-demande', captures: [], sortie: '' }
  return g.mobile
}

/** Ce que le panneau et le rapport montrent de la preuve mobile (VerifView.mobile). */
export function mobileView(g: Gate): MobileView {
  const m = mobileOf(g)
  return {
    etat: m.etat,
    ...(m.app ? { framework: frameworkLabel(m.app.framework) } : {}),
    ...(m.appareil ? { appareil: deviceLabel(m.appareil) } : {}),
    ...(m.commande ? { commande: m.commande } : {}),
    ...(m.emulateur ? { emulateurLance: true } : {}),
    captures: [...m.captures],
    ...(m.note ? { note: m.note } : {}),
  }
}

/** Change la preuve mobile (en place : l'app en fond garde la même référence) et la pousse dans la vue de la porte. */
async function setMobile(cx: PorteCx, g: Gate, patch: Partial<GateMobile>) {
  Object.assign(mobileOf(g), patch)
  await setView(cx, g, { mobile: mobileView(g) }).catch(cx.avale('mobile.vue'))
}

/**
 * L'app mobile du projet (detectMobileApp) : pubspec.yaml, package.json et app.json lus par ioOf, les dossiers android/ et ios/ sondés ;
 * un chemin présent dans deja (déjà lu, même absent) n'est pas relu.
 */
export async function mobileAppOf(cx: PorteCx, ref: ProjectRef, graph?: Graph | null, deja: Record<string, string | undefined> = {}): Promise<MobileApp | undefined> {
  try {
    const io = cx
    const root = normalizePath(ref.racine)
    const texts = await Promise.all(
      MOBILE_MANIFESTES.map(p => (p in deja ? Promise.resolve(deja[p]) : io.fs.read(`${root}/${p}`).then(t => (typeof t === 'string' ? t : undefined), () => undefined))),
    )
    const sondes = Object.fromEntries(await Promise.all(MOBILE_SONDES.map(async d => [d, await io.fs.exists(`${root}/${d}`).catch(() => false)] as const)))
    const stack = graph?.projet.stack
    return detectMobileApp({ files: Object.keys(graph?.fichiers ?? {}), read: Object.fromEntries(MOBILE_MANIFESTES.map((p, i) => [p, texts[i]])), sondes, ...(stack ? { stack } : {}) })
  } catch {
    return undefined
  }
}

/**
 * Les lectures de la preuve mobile (MobileDispo) : l'option, l'app détectée et, sur demande (doctor), les appareils du poste et la
 * commande de lancement retenue (v3.15).
 */
export async function mobileDispo(cx: PorteCx, ref: ProjectRef | undefined, graph: Graph | null | undefined, deja?: Record<string, string | undefined>, avecAppareils = false): Promise<MobileDispo> {
  const app = ref ? await mobileAppOf(cx, ref, graph, deja) : undefined
  return { option: cx.opts.mobile, ...(app ? { app } : {}), ...(await posteSiDemande(cx, ref, app, graph, avecAppareils)) }
}

/** Les appareils du poste et la commande retenue, pour le doctor seulement (option active, app détectée). */
async function posteSiDemande(cx: PorteCx, ref: ProjectRef | undefined, app: MobileApp | undefined, graph: Graph | null | undefined, avec: boolean): Promise<Partial<MobileDispo>> {
  if (!avec || !app || !ref || cx.opts.mobile === 'off') return {}
  return { appareils: await devicesOf(cx, ref, app), ...(await lancementRetenu(cx, ref, app, graph)) }
}

/** La commande de lancement retenue (v3.15) : celle du choix gardé, sinon de la première configuration ; Flutter seulement. */
async function lancementRetenu(cx: PorteCx, ref: ProjectRef, app: MobileApp, graph: Graph | null | undefined): Promise<{ lancement?: string }> {
  if (app.framework !== 'flutter') return {}
  return { lancement: commandeRetenue(app, await lancementOf(cx, ref, app), graph?.projet.verif?.mobile) }
}

/** Les fichiers lus s'ils existent (chemin relatif → texte), sous la racine. */
async function lireSiPresents(cx: PorteCx, root: string, paths: string[]): Promise<Record<string, string | undefined>> {
  const texts = await Promise.all(paths.map(p => cx.fs.read(`${root}/${p}`).then(t => (typeof t === 'string' ? t : undefined), () => undefined)))
  return Object.fromEntries(paths.map((p, i) => [p, texts[i]]))
}

/** Les schémas Xcode partagés du projet (ios/*.xcodeproj/xcshareddata/xcschemes/*.xcscheme). */
async function schemasIos(cx: PorteCx, root: string): Promise<string[]> {
  const projets = (await cx.fs.list(`${root}/ios`).catch(() => [] as string[])).filter(n => n.endsWith('.xcodeproj'))
  const listes = await Promise.all(projets.map(p => cx.fs.list(`${root}/ios/${p}/xcshareddata/xcschemes`).catch(() => [] as string[])))
  return schemasDe(listes.flat())
}

/**
 * Ce que la preuve mobile sait lancer (v3.15) : les configurations de .vscode/launch.json, sinon les flavors Gradle avec leur
 * env/<flavor>.json, et les schémas Xcode ; rien pour Expo et React Native.
 */
export async function lancementOf(cx: PorteCx, ref: ProjectRef, app: MobileApp): Promise<Lancement> {
  if (app.framework !== 'flutter') return { configs: [], schemas: [] }
  const root = normalizePath(ref.racine)
  const read = await lireSiPresents(cx, root, LANCEMENT_FICHIERS)
  const flavors = flavorsDe(read)
  const presents = await Promise.all(flavors.map(f => cx.fs.exists(`${root}/${envDuFlavor(f)}`).catch(() => false)))
  return { configs: lancementsDe({ read, envs: flavors.filter((_, i) => presents[i]) }), schemas: await schemasIos(cx, root) }
}

/**
 * Les appareils du poste pour cette app (listCommands : flutter devices et flutter emulators, ou adb, emulator et simctl), fondus sans
 * doublon ; une commande absente ou en échec ne compte pas. La sortie standard d'abord, l'erreur standard si elle est vide.
 */
async function devicesOf(cx: PorteCx, ref: ProjectRef, app: MobileApp): Promise<Appareil[]> {
  const win = await cx.isWindows()
  const lists = await Promise.all(
    listCommands(app, win ? 'windows' : 'darwin').map(async c => {
      try {
        const r = await cx.run(withShell(c.argv, win ? 'windows' : 'posix'), { cwd: ref.racine, timeoutMs: 45_000 })
        return c.parse(r.stdout.trim() ? r.stdout : r.stderr)
      } catch (err) {
        cx.avale('mobile.appareils')(err)
        return [] as Appareil[]
      }
    }),
  )
  return mergeDevices(...lists)
}

/** La réponse de `verif mobile` au vérificateur, selon l'état de la preuve mobile. */
function mobileAnswer(m: GateMobile): string {
  const ou = m.appareil ? deviceLabel(m.appareil) : 'l’appareil'
  if (m.etat === 'pret') {
    return `revo-flow verif : app ${m.app ? frameworkLabel(m.app.framework) : ''} à l’écran sur ${ou} (${m.commande ?? 'lancée'}${m.emulateur ? ', émulateur démarré par revo-flow' : ''}). L’utilisateur la regarde en direct. Observe avec l’outil mcp__revo-flow__mobile : capture (puis Read), arbre, journal, toucher, glisser, texte, touche — une action à la fois ; cite dans chaque preuve l’écran vu, les exceptions, débordements et erreurs du journal, et « capture n ».`
  }
  if (m.etat === 'refuse') return 'revo-flow verif : l’utilisateur ne lance pas l’app : preuve mobile non vérifiable, dis-le dans tes preuves.'
  if (m.etat === 'ferme') return `revo-flow verif : la question de lancer l’app est restée sans réponse (${m.note ?? 'dialogue fermé'}) : preuve mobile non vérifiable, dis-le dans tes preuves.`
  if (m.etat === 'erreur' && m.note === NO_MOBILE_APP) {
    return 'revo-flow verif : aucune app mobile détectée (ni pubspec.yaml Flutter, ni react-native ou expo dans package.json) : preuve mobile impossible, juge non vérifiable.'
  }
  if (m.etat === 'erreur') return `revo-flow verif : l’app n’a pas été lancée (${m.note ?? 'erreur inconnue'}) : preuve mobile non vérifiable.`
  return 'revo-flow verif : l’app est arrêtée : preuve mobile non vérifiable.'
}

/**
 * `verif mobile` : l'app de la preuve mobile. Un second appel attend la demande en cours et rend la même réponse ; prête, refusée ou en
 * erreur, la réponse reste ; arrêtée (fin de flow puis agent relancé, rechargement du mod), la demande repart, sauf pour un flow arrêté.
 * Lancée tôt (v3.15, mobilePrecoce), elle est déjà en cours : le vérificateur l'attend au lieu d'en relancer une.
 */
export async function mobileTool(cx: PorteCx, g: Gate, isStopped: boolean): Promise<string> {
  if (cx.opts.mobile === 'off') return 'revo-flow verif : preuve mobile désactivée (option mobile) ; juge non vérifiable ce qui demande l’appareil.'
  const m = lanceMobile(cx, g, isStopped)
  await m.attente
  return mobileAnswer(m)
}

/** Les états d'une preuve qui n'a pas abouti quand startMobile lève : elle passe en erreur. */
const EN_ROUTE = new Set<string>(['non-demande', 'question', 'demarrage', 'installation'])

/** La preuve est-elle à (re)demander : jamais demandée, ou arrêtée dans un flow qui ne l'est pas ? */
const aDemander = (m: GateMobile, isStopped: boolean) => m.etat === 'non-demande' || (m.etat === 'arrete' && !isStopped)

/** Lance la demande de la preuve mobile si elle n'est ni en cours ni déjà jouée ; rend la preuve, dont `attente` suit la demande. */
function lanceMobile(cx: PorteCx, g: Gate, isStopped: boolean): GateMobile {
  const m = mobileOf(g)
  if (m.enCours || !aDemander(m, isStopped)) return m
  m.enCours = true
  m.attente = startMobile(cx, g, m)
    .catch(async err => {
      if (EN_ROUTE.has(m.etat)) await setMobile(cx, g, { etat: 'erreur', note: errText(err) })
    })
    .finally(() => {
      m.enCours = false
    })
  return m
}

/**
 * Le lancement précoce (v3.15) : quand les agents non vérificateurs ont fini et que le plan parle de preuve mobile (critère ou tâche du
 * vérificateur), la question de lancement part tout de suite, et le build tourne pendant la porte. register.tsx l'appelle à la fin d'un
 * agent, par un PorteCx. Rien hors d'un flow vérifié, ni avec l'option mobile à off.
 */
export function mobilePrecoce(cx: PorteCx, flow: Flow): void {
  const g = cx.gate()
  if (g && preuveOuverte(cx, g, flow) && lancementPrecoce(flow.agents, g.criteres.map(c => c.texte))) lanceMobile(cx, g, false)
}

/** La porte est-elle celle de ce flow, vérifiée, avec la preuve mobile permise ? */
const preuveOuverte = (cx: PorteCx, g: Gate, flow: Flow) => g.flowId === flow.id && g.mode !== 'off' && cx.opts.mobile !== 'off'

/** Appareils, ou configurations, proposés au plus dans une question (plus « Pas cette fois »). */
const APPAREILS_MAX = 3

/** Ce que la question de lancement sait : l'app, les appareils candidats (le meilleur d'abord), les configurations, le choix gardé. */
type Offre = { app: MobileApp; candidats: Appareil[]; lancement: Lancement; garde?: Choix | undefined }
/** La réponse à une question de lancement : un choix, ou pas de lancement (comment la réponse est venue). */
type Reponse = { choix: Choix } | { how: Comment }

const PAS = 'Pas cette fois'
const NON = { headless: PAS, dismissed: PAS }
const CHANGER = 'Changer'

/**
 * Détecte l'app, lit les appareils et les configurations de lancement, demande à l'utilisateur (choix gardé en un tap, sinon configuration
 * puis appareil), démarre l'émulateur s'il le faut (avec sa fenêtre), lance l'app et attend qu'elle soit à l'écran. Rend quand l'issue
 * est connue (pret, refuse ou erreur). Échap et -p : pas cette fois.
 */
async function startMobile(cx: PorteCx, g: Gate, m: GateMobile): Promise<void> {
  Object.assign(m, { appareil: undefined, note: undefined, sortie: '', stop: undefined, emulateur: undefined, stopEmulateur: undefined, vmService: undefined, commande: undefined, config: undefined })
  const graph = await cx.graphOf(g.ref).catch(cx.avale('cache.graphe', null))
  const app = await mobileAppOf(cx, g.ref, graph)
  if (!app) return setMobile(cx, g, { etat: 'erreur', note: NO_MOBILE_APP })
  m.app = app
  await setMobile(cx, g, { etat: 'question' })
  const tous = await devicesOf(cx, g.ref, app)
  const candidats = rankDevices(tous, app)
  if (!candidats.length) return setMobile(cx, g, aucunAppareil(app))
  const lancement = await lancementOf(cx, g.ref, app)
  const choix = await choisir(cx, g, m, { app, candidats, lancement, garde: retrouveChoix(graph?.projet.verif?.mobile, candidats, lancement.configs) })
  if (choix) await demarrerEtLancer(cx, g, m, { ...choix, schemas: lancement.schemas }, tous)
}

const aucunAppareil = (app: MobileApp): Partial<GateMobile> => ({
  etat: 'erreur',
  note: `aucun appareil ${app.plateformes.join(' ou ')} : branchez un téléphone (adb ou Xcode) ou créez un émulateur / simulateur`,
})

/**
 * La question de lancement : le choix gardé en un tap s'il vaut encore (« Lancer (staging sur SM A515F) », Changer, Pas cette fois),
 * sinon la configuration puis l'appareil. Le choix est gardé dans projet.verif.mobile ; sans choix, la preuve passe en refus ou fermée.
 */
async function choisir(cx: PorteCx, g: Gate, m: GateMobile, o: Offre): Promise<Choix | undefined> {
  const rapide = await questionGardee(cx, g, o)
  if (m.etat !== 'question') return undefined
  const r = rapide ?? (await questionComplete(cx, g, o))
  if (m.etat !== 'question') return undefined
  if ('how' in r) return void (await setMobile(cx, g, noAnswer(r.how)))
  await garderChoix(cx, g, r.choix)
  return r.choix
}

/** Le choix gardé reproposé en un tap, quand il y a quelque chose à changer (plusieurs appareils ou configurations) ; undefined : Changer. */
async function questionGardee(cx: PorteCx, g: Gate, o: Offre): Promise<Reponse | undefined> {
  const garde = aChanger(o) ? o.garde : undefined
  if (!garde) return undefined
  const lancer = `Lancer (${etiquetteChoix(garde)})`
  const r = await askGate(cx, g, `Preuve mobile : relancer l’app ${frameworkLabel(o.app.framework)} de ${g.ref.nom} comme la dernière fois (${etiquetteChoix(garde)}) ? Le vérificateur l’observera en direct.`, [lancer, CHANGER, PAS], NON, 'Preuve mobile : lancer comme la dernière fois ?')
  if (r.answer === lancer) return { choix: garde }
  return r.answer === CHANGER ? undefined : { how: r.how }
}

/** Y a-t-il de quoi changer : plusieurs appareils ou plusieurs configurations ? Sinon, la question simple suffit. */
const aChanger = (o: Offre) => o.candidats.length > 1 || o.lancement.configs.length > 1

/** La configuration (s'il y en a plusieurs), puis l'appareil (déjà dit dans la question de configuration s'il est seul). */
async function questionComplete(cx: PorteCx, g: Gate, o: Offre): Promise<Reponse> {
  const c = await questionConfig(cx, g, o)
  if ('how' in c) return c
  if (c.demandee && o.candidats.length === 1) return { choix: { appareil: o.candidats[0]!, config: c.config } }
  return questionAppareil(cx, g, o, c.config)
}

/** La configuration de lancement : la seule sans question ; plusieurs, l'utilisateur choisit (la première détectée d'abord). */
async function questionConfig(cx: PorteCx, g: Gate, o: Offre): Promise<{ config?: ConfigLancement | undefined; demandee: boolean } | { how: Comment }> {
  const configs = o.lancement.configs.slice(0, APPAREILS_MAX)
  if (configs.length < 2) return { config: configs[0], demandee: false }
  const sur = o.candidats.length === 1 ? ` sur ${deviceLabel(o.candidats[0]!)}` : ''
  const r = await askGate(cx, g, `Lancer l’app ${frameworkLabel(o.app.framework)} de ${g.ref.nom}${sur} pour la preuve mobile : avec quelle configuration (${configs[0]!.origine}) ? Le vérificateur l’observera en direct.`, [...configs.map(c => c.nom), PAS], NON, 'Preuve mobile : quelle configuration ?')
  const config = configs.find(c => c.nom === r.answer)
  return config ? { config, demandee: true } : { how: r.how }
}

/**
 * L'appareil : un seul candidat, « Lancer » ; plusieurs, le choix de l'appareil (un émulateur éteint est démarré avec sa fenêtre).
 * La configuration retenue est dite dans la question.
 */
async function questionAppareil(cx: PorteCx, g: Gate, o: Offre, config: ConfigLancement | undefined): Promise<Reponse> {
  const nom = `${frameworkLabel(o.app.framework)} de ${g.ref.nom}${config ? ` (${config.nom})` : ''}`
  if (o.candidats.length === 1) return questionSeul(cx, g, o.candidats[0]!, nom, config)
  const options = o.candidats.slice(0, APPAREILS_MAX)
  const r = await askGate(cx, g, `Lancer l’app ${nom} pour la preuve mobile : sur quel appareil ? Le vérificateur l’observera en direct (un émulateur éteint est démarré avec sa fenêtre).`, [...options.map(deviceLabel), PAS], NON, 'Preuve mobile : sur quel appareil ?')
  const appareil = options.find(d => deviceLabel(d) === r.answer)
  return appareil ? { choix: { appareil, config } } : { how: r.how }
}

/** Un seul appareil : Lancer, ou Démarrer pour un émulateur éteint. */
async function questionSeul(cx: PorteCx, g: Gate, d: Appareil, nom: string, config: ConfigLancement | undefined): Promise<Reponse> {
  const question =
    d.etat === 'connecte'
      ? `Lancer l’app ${nom} sur ${deviceLabel(d)} ? Le vérificateur l’observera en direct sur l’appareil pour la preuve mobile.`
      : `Démarrer ${deviceLabel(d)} (sa fenêtre s’ouvrira) puis y lancer l’app ${nom} ? Le vérificateur l’observera en direct pour la preuve mobile.`
  const r = await askGate(cx, g, question, ['Lancer', PAS], NON, 'Preuve mobile : lancer l’app sur l’appareil ?')
  return r.answer === 'Lancer' ? { choix: { appareil: d, config } } : { how: r.how }
}

/** Une ProjetVerif vide, pour garder un choix avant toute commande confirmée (sans `confirme` : la confirmation reste à faire). */
const VERIF_VIDE: ProjetVerif = { commandes: [], manifestes: {}, instables: [], pieges: [], bases: [] }

/** Le choix gardé dans projet.verif.mobile, pour le flow suivant. */
async function garderChoix(cx: PorteCx, g: Gate, c: Choix): Promise<void> {
  const le = new Date(await cx.now()).toISOString()
  await cx.saveVerif(g.ref, v => ({ ...(v ?? VERIF_VIDE), mobile: choixAGarder(c, le) })).catch(cx.avale('mobile.choix'))
}

/**
 * Démarre l'émulateur choisi s'il est éteint, puis lance l'app avec la configuration retenue (argsPour : sur iOS, --flavor seulement
 * si un schéma Xcode du même nom existe).
 */
async function demarrerEtLancer(cx: PorteCx, g: Gate, m: GateMobile, c: Choix & { schemas: string[] }, tous: Appareil[]): Promise<void> {
  m.appareil = c.appareil
  if (c.appareil.etat !== 'connecte' && !(await allumer(cx, g, m, c.appareil, tous))) return
  const d = m.appareil!
  // Le code du flow est dans le worktree voisin quand il y écrit (v3.15) : l'app part de là.
  const cwd = (await adopteWorktree(cx, g)) ?? g.ref.racine
  const argv = runCommand(m.app!, d, envDepuis(argsPour(c.config, d.plateforme, c.schemas), g.ref.racine, cwd))
  m.config = c.config?.nom
  await setMobile(cx, g, { etat: 'installation', commande: commandeMobile(argv) })
  cx.toast(`revo-flow : lancement de l’app sur ${d.nom} ; le premier build peut être long (${Math.round(MOBILE_ATTENTE_MS / 60_000)} min au plus)`, { timeoutMs: 10_000 })
  await spawnApp(cx, g, m, argv, cwd)
}

/** Allume l'émulateur ou le simulateur choisi ; false s'il ne s'allume pas (erreur dite) ou si la preuve a changé d'état entre-temps. */
async function allumer(cx: PorteCx, g: Gate, m: GateMobile, choisi: Appareil, tous: Appareil[]): Promise<boolean> {
  await setMobile(cx, g, { etat: 'demarrage' })
  cx.toast(`revo-flow : démarrage de ${choisi.nom}, sa fenêtre s’ouvre`)
  const allume = await bootEmulator(cx, g, m, m.app!, choisi, tous)
  if (etatRelu(m) !== 'demarrage') return false
  if (!allume) {
    await m.stopEmulateur?.().catch(() => undefined)
    await setMobile(cx, g, { etat: 'erreur', note: `${choisi.nom} ne s’est pas allumé en ${Math.round(EMULATEUR_ATTENTE_MS / 1000)} s` })
    return false
  }
  // L'émulateur à éteindre en fin de flow est celui qui s'est connecté (emulator-5554), pas le nom de l'AVD.
  m.appareil = allume
  m.emulateur = allume
  return true
}

/**
 * Démarre un émulateur ou un simulateur éteint (launchCommands : fenêtre visible) et attend qu'il soit connecté : simctl le dit Booted, ou un
 * emulator-NNNN nouveau apparaît dans adb avec sys.boot_completed. Rend l'appareil allumé, ou undefined après EMULATEUR_ATTENTE_MS (ou si
 * la preuve a changé d'état). Le processus `emulator -avd` est gardé (stopEmulateur le ferme) ; revo-flow l'éteindra en fin de flow.
 */
async function bootEmulator(cx: PorteCx, g: Gate, m: GateMobile, app: MobileApp, lance: Appareil, avant: Appareil[]): Promise<Appareil | undefined> {
  const win = await cx.isWindows()
  const os = win ? 'windows' : 'posix'
  m.emulateur = lance
  for (const c of launchCommands(app, lance)) {
    try {
      if (c.garder) {
        const proc = await cx.spawn({ argv: withShell(c.argv, os), cwd: g.ref.racine })
        const it = iteratorOf(proc)
        m.stopEmulateur = async () => {
          for (const [target, name] of [[it, 'return'], [proc, 'return'], [proc, 'kill']] as const) {
            try {
              const fn = (target as Record<string, unknown> | null | undefined)?.[name]
              if (typeof fn === 'function') void Promise.resolve(fn.call(target)).catch(() => undefined)
            } catch {
              // déjà fermé
            }
          }
        }
        // La sortie de l'émulateur est lue et jetée : quitter la boucle le tuerait.
        if (it)
          void (async () => {
            try {
              for (;;) if ((await it.next()).done) break
            } catch {
              // l'émulateur est parti
            }
          })()
      } else await cx.run(withShell(c.argv, os), { cwd: g.ref.racine, timeoutMs: 60_000 })
    } catch (err) {
      await setMobile(cx, g, { note: `démarrage impossible : ${errText(err)}` })
      return undefined
    }
  }
  const debut = await cx.now()
  for (;;) {
    if (m.etat !== 'demarrage') return undefined
    const apres = await devicesOf(cx, g.ref, app)
    const d = bootedDevice(lance, avant, apres)
    if (d && (d.plateforme !== 'android' || (await androidBooted(cx, d, os)))) return d
    if ((await cx.now()) - debut >= EMULATEUR_ATTENTE_MS) return undefined
    await new Promise<void>(resolve => void cx.after(EMULATEUR_SONDE_MS, () => resolve()))
  }
}

/** Android a fini de démarrer : `adb shell getprop sys.boot_completed` rend 1. */
async function androidBooted(cx: PorteCx, d: Appareil, os: 'windows' | 'posix'): Promise<boolean> {
  try {
    const r = await cx.run(withShell(['adb', '-s', d.id, 'shell', 'getprop', 'sys.boot_completed'], os), { timeoutMs: 15_000 })
    return r.stdout.trim() === '1'
  } catch {
    return false
  }
}

/**
 * Lance l'app sur l'appareil ($.process.spawn, cmd /c sous Windows) et lit sa sortie en fond, comme spawnServer : app à l'écran
 * (appReadyFromOutput) → pret ; échec de build ou de pose (appFailedFromOutput : flavor, .apk introuvable…), processus mort ou 15 min
 * sans signe (MOBILE_ATTENTE_MS : le premier build Gradle est long) → erreur (le processus est arrêté), avec la commande essayée.
 * Rend quand l'issue est connue ; la lecture continue ensuite (le journal du vérificateur la lit). Jamais d'exception.
 */
async function spawnApp(cx: PorteCx, g: Gate, m: GateMobile, argv: string[], cwd: string): Promise<void> {
  const os = (await cx.isWindows()) ? 'windows' : 'posix'
  let proc: unknown
  try {
    proc = await cx.spawn({ argv: withShell(argv, os), cwd })
  } catch (err) {
    return setMobile(cx, g, { etat: 'erreur', note: avecCommande(m, `lancement impossible : ${errText(err)}`) })
  }
  const it = iteratorOf(proc)
  if (!it) return setMobile(cx, g, { etat: 'erreur', note: 'lancement impossible : sortie de l’app illisible' })
  const suivi: Suivi = { isStopped: false, isSettled: false }
  suivi.arret = arretDe(proc, it, suivi)
  m.stop = suivi.arret
  if (m.etat !== 'installation') return suivi.arret()
  await suivreApp(cx, g, m, it, suivi)
}

/** Le suivi d'une app lancée : arrêtée (par revo-flow ou morte), issue connue (prête ou en erreur), son arrêt et le délai à annuler. */
type Suivi = { isStopped: boolean; isSettled: boolean; arret?: () => Promise<void>; annule?: () => void }
type Issue = (patch: Partial<GateMobile>, kill?: boolean) => Promise<void>

/** La note d'un lancement raté, avec la configuration et la commande essayées (v3.15). */
function avecCommande(m: GateMobile, note: string): string {
  if (!m.commande) return note
  return `${note} ; ${m.config ? `configuration « ${m.config} » essayée` : 'commande essayée'} : ${m.commande}`
}

/** Appelle return ou kill sur l'itérateur ou le processus, au mieux. */
function appelle(target: unknown, name: 'return' | 'kill') {
  try {
    const fn = (target as Record<string, unknown> | null)?.[name]
    if (typeof fn === 'function') void Promise.resolve(fn.call(target)).catch(() => undefined)
  } catch {
    // déjà fermé
  }
}

/** L'arrêt de l'app lancée : l'itérateur fermé, puis le processus, une seule fois. */
function arretDe(proc: unknown, it: AsyncIterator<unknown>, suivi: Suivi): () => Promise<void> {
  return async () => {
    if (suivi.isStopped) return
    suivi.isStopped = true
    appelle(it, 'return')
    if (proc !== it) appelle(proc, 'return')
    appelle(proc, 'kill')
  }
}

/** Attend l'issue du lancement (prête, échec dans la sortie, processus mort ou délai dépassé) ; la sortie reste lue ensuite. */
function suivreApp(cx: PorteCx, g: Gate, m: GateMobile, it: AsyncIterator<unknown>, suivi: Suivi): Promise<void> {
  return new Promise<void>(resolve => {
    const issue = issueDe(cx, g, m, suivi, resolve)
    const timer = cx.after(MOBILE_ATTENTE_MS, () => void issue({ etat: 'erreur', note: avecCommande(m, `l’app n’est pas à l’écran après ${Math.round(MOBILE_ATTENTE_MS / 60_000)} min`) }, true)) as unknown as
      | { cancel?: () => void }
      | undefined
    suivi.annule = () => timer?.cancel?.()
    void lireSortie(cx, g, m, it, suivi, issue).catch(cx.avale('mobile.processus'))
  })
}

/** L'issue du lancement, une seule fois : le délai annulé, l'app arrêtée si demandé, la preuve mise à jour, l'attente rendue. */
function issueDe(cx: PorteCx, g: Gate, m: GateMobile, suivi: Suivi, resolve: () => void): Issue {
  return async (patch, kill = false) => {
    if (suivi.isSettled) return
    suivi.isSettled = true
    suivi.annule?.()
    if (kill) await suivi.arret?.()
    await setMobile(cx, g, patch)
    if (patch.etat === 'pret') cx.toast(`revo-flow : app à l’écran sur ${m.appareil?.nom ?? 'l’appareil'}, le vérificateur la regarde`)
    resolve()
  }
}

/** Ce que la sortie dit : l'app à l'écran (pret), un échec (erreur, l'app arrêtée), ou rien encore. */
function issueDeSortie(m: GateMobile): { patch: Partial<GateMobile>; kill: boolean } | undefined {
  const ready = appReadyFromOutput(m.sortie)
  if (ready) return { patch: { etat: 'pret', ...(ready.vmService ? { vmService: ready.vmService } : {}) }, kill: false }
  const failed = appFailedFromOutput(m.sortie)
  return failed ? { patch: { etat: 'erreur', note: avecCommande(m, failed) }, kill: true } : undefined
}

/** Lit la sortie de l'app jusqu'à sa fin : chaque morceau gardé (8 000 caractères) et jugé tant que l'issue n'est pas connue. */
async function lireSortie(cx: PorteCx, g: Gate, m: GateMobile, it: AsyncIterator<unknown>, suivi: Suivi, issue: Issue): Promise<void> {
  try {
    for (let r = await it.next(); !r.done; r = await it.next()) {
      m.sortie = (m.sortie + chunkText(r.value)).slice(-MOBILE_SORTIE_MAX)
      const vu = suivi.isSettled ? undefined : issueDeSortie(m)
      if (vu) await issue(vu.patch, vu.kill)
    }
  } catch {
    // la sortie est perdue : le processus aussi
  }
  await finDeSortie(cx, g, m, suivi, issue)
}

/** La sortie s'est tue : sans issue, l'app s'est arrêtée (erreur) ; morte après avoir été à l'écran, la preuve n'a plus d'app. */
async function finDeSortie(cx: PorteCx, g: Gate, m: GateMobile, suivi: Suivi, issue: Issue): Promise<void> {
  if (suivi.isStopped) return
  suivi.isStopped = true
  const note = avecCommande(m, `l’app s’est arrêtée : ${lastLine(m.sortie)}`)
  if (!suivi.isSettled) await issue({ etat: 'erreur', note })
  else if (m.etat === 'pret') await setMobile(cx, g, { etat: 'erreur', note })
}

/**
 * Arrête l'app lancée par revo-flow et éteint l'émulateur ou le simulateur qu'il a démarré (jamais un appareil déjà allumé ni un téléphone) :
 * fin de flow, Tout arrêter, flow abandonné, porte remplacée. Prête, en question, en démarrage ou en installation : arrete ; refuse, erreur
 * et non-demande restent. Jamais d'exception.
 */
export async function stopMobile(cx: PorteCx, g: Gate | undefined) {
  const m = g?.mobile
  if (!g || !m) return
  try {
    await m.stop?.()
  } catch {
    // arrêt au mieux : l'app meurt aussi avec le module
  }
  m.stop = undefined
  if (m.emulateur) {
    try {
      const os = (await cx.isWindows()) ? 'windows' : 'posix'
      await cx.run(withShell(shutdownCommand(m.emulateur), os), { timeoutMs: 20_000 }).catch(cx.avale('mobile.arret'))
      await m.stopEmulateur?.()
    } catch (err) {
      cx.avale('mobile.arret')(err)
      // l'émulateur reste allumé : l'utilisateur le fermera
    }
    m.stopEmulateur = undefined
  }
  if (PREUVE_CLOSE.has(m.etat)) return
  m.etat = 'arrete'
  await setView(cx, g, { mobile: mobileView(g) }).catch(cx.avale('mobile.vue'))
}

/**
 * Le base64 d'un fichier, par une commande du poste (le système de fichiers du mod ne lit que du texte) : openssl base64 -A, base64 -i
 * (macOS) ou base64 -w 0 (Linux) ; certutil -encode sous Windows (en-tête et pied retirés). undefined si rien n'y arrive.
 */
async function base64Of(cx: PorteCx, path: string, os: 'windows' | 'posix'): Promise<string | undefined> {
  const propre = (t: string) => t.replace(/-----(?:BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '')
  if (os === 'windows') {
    const txt = `${path}.b64`
    try {
      const r = await cx.run(['certutil', '-encode', '-f', path, txt], { timeoutMs: 20_000 })
      if (r.exitCode !== 0) return undefined
      const t = await cx.fs.read(txt)
      return typeof t === 'string' && t ? propre(t) : undefined
    } catch {
      return undefined
    }
  }
  for (const argv of [
    ['openssl', 'base64', '-A', '-in', path],
    ['base64', '-i', path],
    ['base64', '-w', '0', path],
  ]) {
    try {
      const r = await cx.run(argv, { timeoutMs: 20_000 })
      const t = propre(r.stdout)
      if (r.exitCode === 0 && t) return t
    } catch {
      // essai suivant
    }
  }
  return undefined
}

/**
 * L'outil mobile : capture, arbre, journal, toucher, glisser, texte, touche, sur l'app prête de la preuve mobile, pour le vérificateur
 * seul. Chaque action passe par une commande du poste (flutter screenshot, adb, simctl) ; l'erreur est dite en texte.
 */
export async function mobileActionTool(cx: PorteCx, e: Record<string, unknown> & { agentId?: string }): Promise<string> {
  const action = text(e.action).toLowerCase()
  const g = cx.gate()
  const flow = await cx.flow()
  if (!g || !flow || flow.id !== g.flowId || flow.phase === 'done') return 'revo-flow mobile : aucun flow vérifié en cours.'
  if (!e.agentId || !cx.verifierAgents.has(e.agentId)) return 'revo-flow mobile : outil réservé au vérificateur.'
  const m = g.mobile
  if (!m || m.etat !== 'pret' || !m.app || !m.appareil) {
    return 'revo-flow mobile : la preuve mobile n’est pas ouverte ; appelle d’abord mcp__revo-flow__verif action "mobile", puis réessaie.'
  }
  const os = (await cx.isWindows()) ? 'windows' : 'posix'
  const run = async (argv: string[], timeoutMs = 60_000) => {
    const r = await cx.run(withShell(argv, os), { cwd: g.ref.racine, timeoutMs })
    return { ok: r.exitCode === 0, out: r.stdout, err: lastLine(r.stderr || r.stdout) }
  }
  const d = m.appareil
  switch (action) {
    case 'capture': {
      m.prises = Math.max(m.prises ?? 0, m.captures.length) + 1
      const n = m.prises
      const png = `${(await verifIoOf(cx, g)).sorties}/capture-${n}.png`
      const steps = captureCommands(m.app, d, png)
      if (!steps) return `revo-flow mobile : pas de capture possible sur ${deviceLabel(d)} (iPhone branché sans Flutter) ; juge avec le journal, sinon non vérifiable.`
      // Le dossier des sorties existe grâce au .txt (le système de fichiers du mod crée les dossiers) ; il reçoit ensuite le base64 du panneau.
      await cx.fs.write(`${png}.txt`, '')
      for (const argv of steps) {
        const r = await run(argv, 90_000)
        if (!r.ok) return `revo-flow mobile : capture ${n} impossible (${argv[0]} : ${r.err || 'échec'}) ; réessaie, ou juge avec l’arbre et le journal.`
      }
      if (!(await cx.fs.exists(png).catch(() => false))) return `revo-flow mobile : capture ${n} non écrite (${png} absent) ; réessaie.`
      const b64 = await base64Of(cx, png, os)
      if (b64) await cx.fs.write(`${png}.txt`, b64)
      m.captures.push(png)
      await setMobile(cx, g, {})
      return `revo-flow mobile : capture ${n} écrite : ${png} — lis-la avec l’outil Read pour la voir, et cite « capture ${n} » dans ta preuve.`
    }
    case 'arbre': {
      const steps = treeCommands(d)
      if (!steps) return `revo-flow mobile : pas d’arbre des vues sur ${deviceLabel(d)} (iOS) ; observe avec capture et journal.`
      let dernier = ''
      for (const argv of steps) {
        const r = await run(argv)
        if (!r.ok) return `revo-flow mobile : arbre illisible (${r.err || 'échec'}) ; réessaie après une capture.`
        dernier = r.out
      }
      const arbre = condenseUiTree(dernier)
      return arbre ? `revo-flow mobile : vues à l’écran de ${d.nom} (classe « texte » [description] #id · centre x,y) :\n${arbre}` : 'revo-flow mobile : aucune vue avec un texte ou un id à l’écran (écran vide, ou en cours de dessin) ; prends une capture.'
    }
    case 'journal': {
      const n = countIssues(m.sortie)
      const lignes = [`revo-flow mobile : journal de l’app (${m.commande ?? 'lancement'}) — exceptions : ${n.exceptions}, débordements : ${n.debordements}, erreurs : ${n.erreurs}`, tailLines(m.sortie, JOURNAL_LIGNES) || '(rien encore)']
      const logcat = logCommand(d)
      if (logcat) {
        const r = await run(logcat, 30_000).catch(cx.avale('mobile.logcat'))
        if (r?.ok && r.out.trim()) lignes.push('--- logcat, dernières erreurs de l’appareil ---', tailLines(r.out, 30))
      }
      return lignes.join('\n')
    }
    case 'toucher':
    case 'glisser':
    case 'texte':
    case 'touche': {
      const argv = gestureCommand(d, action, e)
      if (!argv) {
        return d.plateforme !== 'android'
          ? `revo-flow mobile : pas de geste sur ${deviceLabel(d)} (iOS) : observe avec capture et journal, ou dis le critère non vérifiable.`
          : `revo-flow mobile : ${action} demande ${action === 'toucher' ? 'x et y' : action === 'glisser' ? 'x1, y1, x2 et y2' : action === 'texte' ? '« texte »' : '« touche » (retour, accueil, entree)'}.`
      }
      const r = await run(argv, 30_000)
      if (!r.ok) return `revo-flow mobile : ${action} refusé par l’appareil (${r.err || 'échec'}).`
      return `revo-flow mobile : ${describeCall(MOBILE_TOOL, e).replace(/^Mobile /, '')} fait sur ${d.nom} ; prends une capture pour voir le résultat.`
    }
    default:
      return `revo-flow mobile : action « ${action} » inconnue (capture, arbre, journal, toucher, glisser, texte, touche).`
  }
}
