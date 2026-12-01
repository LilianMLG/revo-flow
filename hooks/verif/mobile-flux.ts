// La preuve mobile (v3.1, docs/rd-v2/execution.md §3) : l'app Flutter, React Native ou Expo lancée sur un appareil pour le vérificateur,
// l'émulateur démarré au besoin, et l'outil mobile (capture, arbre, journal, gestes). Pas de `$` ici : tout passe par le PorteCx de register.tsx.
import type { Graph } from '../../types/cache'
import type { Appareil, MobileApp, MobileView } from '../../types/verif'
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
  type Gate,
  type GateMobile,
  type PorteCx,
} from './porte-base'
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

/** Les lectures de la preuve mobile (MobileDispo) : l'option, l'app détectée et, sur demande (doctor), les appareils du poste. */
export async function mobileDispo(cx: PorteCx, ref: ProjectRef | undefined, graph: Graph | null | undefined, deja?: Record<string, string | undefined>, avecAppareils = false): Promise<MobileDispo> {
  const app = ref ? await mobileAppOf(cx, ref, graph, deja) : undefined
  if (cx.opts.mobile === 'off') return { option: 'off', ...(app ? { app } : {}) }
  const appareils = app && avecAppareils && ref ? await devicesOf(cx, ref, app) : undefined
  return { option: cx.opts.mobile, ...(app ? { app } : {}), ...(appareils ? { appareils } : {}) }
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
 */
export async function mobileTool(cx: PorteCx, g: Gate, isStopped: boolean): Promise<string> {
  if (cx.opts.mobile === 'off') return 'revo-flow verif : preuve mobile désactivée (option mobile) ; juge non vérifiable ce qui demande l’appareil.'
  const m = mobileOf(g)
  if (!m.enCours && (m.etat === 'non-demande' || (m.etat === 'arrete' && !isStopped))) {
    m.enCours = true
    m.attente = startMobile(cx, g, m)
      .catch(async err => {
        if (m.etat === 'question' || m.etat === 'demarrage' || m.etat === 'installation' || m.etat === 'non-demande') await setMobile(cx, g, { etat: 'erreur', note: errText(err) })
      })
      .finally(() => {
        m.enCours = false
      })
  }
  await m.attente
  return mobileAnswer(m)
}

/** Appareils proposés au plus dans la question (plus « Pas cette fois »). */
const APPAREILS_MAX = 3

/**
 * Détecte l'app, lit les appareils, choisit (téléphone branché d'abord, puis émulateur ou simulateur allumé, puis à démarrer), puis demande
 * à l'utilisateur : un seul candidat, « Lancer » ; plusieurs, le choix de l'appareil. Démarre l'émulateur s'il le faut (avec sa fenêtre),
 * lance l'app et attend qu'elle soit à l'écran. Rend quand l'issue est connue (pret, refuse ou erreur). Échap et -p : pas cette fois.
 */
async function startMobile(cx: PorteCx, g: Gate, m: GateMobile): Promise<void> {
  Object.assign(m, { appareil: undefined, note: undefined, sortie: '', stop: undefined, emulateur: undefined, stopEmulateur: undefined, vmService: undefined, commande: undefined })
  const graph = await cx.graphOf(g.ref).catch(cx.avale('cache.graphe', null))
  const app = await mobileAppOf(cx, g.ref, graph)
  if (!app) return setMobile(cx, g, { etat: 'erreur', note: NO_MOBILE_APP })
  m.app = app
  await setMobile(cx, g, { etat: 'question' })
  const tous = await devicesOf(cx, g.ref, app)
  const candidats = rankDevices(tous, app)
  if (!candidats.length) {
    return setMobile(cx, g, {
      etat: 'erreur',
      note: `aucun appareil ${app.plateformes.join(' ou ')} : branchez un téléphone (adb ou Xcode) ou créez un émulateur / simulateur`,
    })
  }
  const no = { headless: 'Pas cette fois', dismissed: 'Pas cette fois' }
  const nom = frameworkLabel(app.framework)
  let choisi: Appareil | undefined
  let how: 'utilisateur' | 'headless' | 'ferme' = 'utilisateur'
  if (candidats.length === 1) {
    const d = candidats[0]!
    const r = await askGate(
      cx,
      g,
      d.etat === 'connecte'
        ? `Lancer l’app ${nom} de ${g.ref.nom} sur ${deviceLabel(d)} ? Le vérificateur l’observera en direct sur l’appareil pour la preuve mobile.`
        : `Démarrer ${deviceLabel(d)} (sa fenêtre s’ouvrira) puis y lancer l’app ${nom} de ${g.ref.nom} ? Le vérificateur l’observera en direct pour la preuve mobile.`,
      ['Lancer', 'Pas cette fois'],
      no,
      'Preuve mobile : lancer l’app sur l’appareil ?',
    )
    if (m.etat !== 'question') return
    how = r.how
    if (r.answer === 'Lancer') choisi = d
  } else {
    const options = candidats.slice(0, APPAREILS_MAX)
    const r = await askGate(
      cx,
      g,
      `Lancer l’app ${nom} de ${g.ref.nom} pour la preuve mobile : sur quel appareil ? Le vérificateur l’observera en direct (un émulateur éteint est démarré avec sa fenêtre).`,
      [...options.map(deviceLabel), 'Pas cette fois'],
      no,
      'Preuve mobile : sur quel appareil ?',
    )
    if (m.etat !== 'question') return
    how = r.how
    choisi = options.find(d => deviceLabel(d) === r.answer)
  }
  if (!choisi) return setMobile(cx, g, noAnswer(how))
  m.appareil = choisi
  if (choisi.etat !== 'connecte') {
    await setMobile(cx, g, { etat: 'demarrage' })
    cx.toast(`revo-flow : démarrage de ${choisi.nom}, sa fenêtre s’ouvre`)
    const allume = await bootEmulator(cx, g, m, app, choisi, tous)
    if (etatRelu(m) !== 'demarrage') return
    if (!allume) {
      await m.stopEmulateur?.().catch(() => undefined)
      return setMobile(cx, g, { etat: 'erreur', note: `${choisi.nom} ne s’est pas allumé en ${Math.round(EMULATEUR_ATTENTE_MS / 1000)} s` })
    }
    // L'émulateur à éteindre en fin de flow est celui qui s'est connecté (emulator-5554), pas le nom de l'AVD.
    m.appareil = allume
    m.emulateur = allume
  }
  await setMobile(cx, g, { etat: 'installation', commande: commandeMobile(runCommand(app, m.appareil)) })
  cx.toast(`revo-flow : lancement de l’app sur ${m.appareil.nom} ; le premier build peut être long (${Math.round(MOBILE_ATTENTE_MS / 60_000)} min au plus)`, { timeoutMs: 10_000 })
  await spawnApp(cx, g, m, app, m.appareil)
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
 * (appReadyFromOutput) → pret ; échec de build ou de pose, processus mort ou 15 min sans signe (MOBILE_ATTENTE_MS : le premier build Gradle
 * est long) → erreur (le processus est arrêté). Rend
 * quand l'issue est connue ; la lecture continue ensuite (le journal du vérificateur la lit). Jamais d'exception.
 */
async function spawnApp(cx: PorteCx, g: Gate, m: GateMobile, app: MobileApp, d: Appareil): Promise<void> {
  const os = (await cx.isWindows()) ? 'windows' : 'posix'
  const argv = runCommand(app, d)
  let proc: unknown
  try {
    proc = await cx.spawn({ argv: withShell(argv, os), cwd: g.ref.racine })
  } catch (err) {
    return setMobile(cx, g, { etat: 'erreur', note: `lancement impossible : ${errText(err)}` })
  }
  const it = iteratorOf(proc)
  if (!it) return setMobile(cx, g, { etat: 'erreur', note: 'lancement impossible : sortie de l’app illisible' })
  let isStopped = false
  const stop = async () => {
    if (isStopped) return
    isStopped = true
    const call = (target: unknown, name: 'return' | 'kill') => {
      try {
        const fn = (target as Record<string, unknown> | null)?.[name]
        if (typeof fn === 'function') void Promise.resolve(fn.call(target)).catch(() => undefined)
      } catch {
        // déjà fermé
      }
    }
    call(it, 'return')
    if (proc !== it) call(proc, 'return')
    call(proc, 'kill')
  }
  m.stop = stop
  if (m.etat !== 'installation') {
    await stop()
    return
  }
  await new Promise<void>(resolve => {
    let isSettled = false
    let timer: { cancel?: () => void } | undefined
    const settle = async (patch: Partial<GateMobile>, kill = false) => {
      if (isSettled) return
      isSettled = true
      timer?.cancel?.()
      if (kill) await stop()
      await setMobile(cx, g, patch)
      if (patch.etat === 'pret') cx.toast(`revo-flow : app à l’écran sur ${d.nom}, le vérificateur la regarde`)
      resolve()
    }
    timer = cx.after(MOBILE_ATTENTE_MS, () => void settle({ etat: 'erreur', note: `l’app n’est pas à l’écran après ${Math.round(MOBILE_ATTENTE_MS / 60_000)} min` }, true)) as unknown as
      | { cancel?: () => void }
      | undefined
    void (async () => {
      try {
        for (;;) {
          const r = await it.next()
          if (r.done) break
          m.sortie = (m.sortie + chunkText(r.value)).slice(-MOBILE_SORTIE_MAX)
          if (isSettled) continue
          const ready = appReadyFromOutput(m.sortie)
          if (ready) await settle({ etat: 'pret', ...(ready.vmService ? { vmService: ready.vmService } : {}) })
          else {
            const failed = appFailedFromOutput(m.sortie)
            if (failed) await settle({ etat: 'erreur', note: failed }, true)
          }
        }
      } catch {
        // la sortie est perdue : le processus aussi
      }
      if (isStopped) return
      isStopped = true
      const note = `l’app s’est arrêtée : ${lastLine(m.sortie)}`
      if (!isSettled) await settle({ etat: 'erreur', note })
      // Morte après avoir été à l'écran : la preuve mobile n'a plus d'app, les actions sont refusées.
      else if (m.etat === 'pret') await setMobile(cx, g, { etat: 'erreur', note })
    })().catch(cx.avale('mobile.processus'))
  })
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
