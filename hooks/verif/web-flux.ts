// La preuve web (v3, docs/rd-v2/execution.md §2) : le serveur de dev que le vérificateur ouvre dans le navigateur, détecté, demandé à
// l'utilisateur, lancé et suivi, et les captures d'écran du vérificateur. Pas de `$` ici : tout passe par le PorteCx de register.tsx.
import type { Graph } from '../../types/cache'
import type { WebServeur, WebView } from '../../types/verif'
import { normalizePath, type ProjectRef } from '../cache/store'
import { mobileView } from './mobile-flux'
import {
  PREUVE_CLOSE,
  askGate,
  chunkText,
  errText,
  iteratorOf,
  lastLine,
  noAnswer,
  setView,
  verifIoOf,
  type Gate,
  type GateWeb,
  type PorteCx,
} from './porte-base'
import { withShell } from './scope'
import { WEB_ATTENTE_MS, WEB_MANIFESTES, capturePath, commandeText, detectDevServer, extractPng, portFatalInOutput, urlFromOutput, type WebDispo } from './web'

/** La sortie du serveur de dev gardée pour y lire l'URL (et la dernière ligne quand il meurt) : les 8 000 derniers caractères. */
const WEB_SORTIE_MAX = 8000

/** La note d'une preuve web sans serveur de dev détecté : la réponse au vérificateur le dit à part. */
const NO_DEV_SERVER = 'aucun serveur de dev détecté'

/** La preuve web de la porte, créée à la première demande. */
function webOf(g: Gate): GateWeb {
  if (!g.web) g.web = { etat: 'non-demande', captures: [], sortie: '' }
  return g.web
}

/** Ce que le panneau et le rapport montrent de la preuve web (VerifView.web). */
export function webView(g: Gate): WebView {
  const w = webOf(g)
  const commande = w.serveur ? commandeText(w.serveur) : w.commande
  return {
    etat: w.etat,
    ...(commande ? { commande } : {}),
    ...(w.url ? { url: w.url } : {}),
    ...(w.existant ? { existant: true } : {}),
    captures: [...w.captures],
    ...(w.note ? { note: w.note } : {}),
  }
}

/** Change la preuve web (en place : le serveur en fond garde la même référence) et la pousse dans la vue de la porte. */
async function setWeb(cx: PorteCx, g: Gate, patch: Partial<GateWeb>) {
  Object.assign(webOf(g), patch)
  await setView(cx, g, { web: webView(g) }).catch(cx.avale('web.vue'))
}

/**
 * Les lectures de la preuve web (WebDispo) : le serveur de dev détecté et la présence de REVO_WEB_LOGIN, jamais sa valeur ailleurs.
 * deja : les fichiers déjà lus par l'appelant (chemin relatif → texte), qui ne sont pas relus.
 */
export async function webDispo(cx: PorteCx, ref: ProjectRef | undefined, graph: Graph | null | undefined, deja?: Record<string, string | undefined>): Promise<WebDispo> {
  if (cx.opts.web === 'off') return { option: 'off', login: false }
  const serveur = ref ? await devServerOf(cx, ref, graph, deja) : undefined
  const login = await cx.webLogin()
  return { option: cx.opts.web, ...(serveur ? { serveur } : {}), login }
}

/**
 * Le serveur de dev du projet (detectDevServer) : package.json, .env et les nuxt.config.* / vite.config.* de la racine, lus par ioOf ;
 * un chemin présent dans deja (déjà lu, même absent) n'est pas relu.
 */
async function devServerOf(cx: PorteCx, ref: ProjectRef, graph: Graph | null | undefined, deja: Record<string, string | undefined> = {}): Promise<WebServeur | undefined> {
  try {
    const files = Object.keys(graph?.fichiers ?? {})
    const paths = [...new Set([...WEB_MANIFESTES, ...files.filter(p => /^(nuxt|vite)\.config\.[a-z]+$/i.test(p))])]
    const io = cx
    const root = normalizePath(ref.racine)
    const texts = await Promise.all(
      paths.map(p => (p in deja ? Promise.resolve(deja[p]) : io.fs.read(`${root}/${p}`).then(t => (typeof t === 'string' ? t : undefined), () => undefined))),
    )
    const stack = graph?.projet.stack
    return detectDevServer({ files, read: Object.fromEntries(paths.map((p, i) => [p, texts[i]])), ...(stack ? { stack } : {}) })
  } catch {
    return undefined
  }
}

/**
 * Le port est-il déjà pris par un serveur à l'écoute ? Windows : netstat -ano (IPv4 et IPv6), une ligne TCP dont l'adresse locale
 * finit en :<port>, à l'écoute ; ailleurs : lsof -nP -iTCP:<port> -sTCP:LISTEN, sortie non vide. Une commande qui échoue vaut « libre ».
 */
async function portTaken(cx: PorteCx, port: number): Promise<boolean> {
  try {
    if (await cx.isWindows()) {
      const r = await cx.run(['netstat', '-ano'], { timeoutMs: 10_000 })
      return r.stdout.split(/\r?\n/).some(line => {
        const cols = line.trim().split(/\s+/)
        return cols[0]?.toUpperCase() === 'TCP' && !!cols[1]?.endsWith(`:${port}`) && (/LISTENING/i.test(line) || /^(0\.0\.0\.0|\[::\]|\*):[0*]$/.test(cols[2] ?? ''))
      })
    }
    const r = await cx.run(['lsof', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { timeoutMs: 10_000 })
    return r.exitCode === 0 && r.stdout.trim().length > 0
  } catch {
    return false
  }
}

/** La réponse de `verif web` au vérificateur, selon l'état de la preuve web. */
function webAnswer(w: GateWeb): string {
  const commande = w.serveur ? commandeText(w.serveur) : (w.commande ?? 'serveur de dev')
  if (w.etat === 'pret' && w.url) {
    return `revo-flow verif : serveur prêt sur ${w.url} (${commande}, ${w.existant ? 'déjà en marche' : 'démarré par revo-flow'}) — navigue seulement sur cette origine ; cite dans chaque preuve l’URL, l’élément vu, le nombre d’erreurs console et de réponses 4xx/5xx ; une capture par critère (computer screenshot).`
  }
  if (w.etat === 'refuse') return 'revo-flow verif : l’utilisateur ne démarre pas le serveur : preuve web non vérifiable, dis-le dans tes preuves.'
  if (w.etat === 'ferme') return `revo-flow verif : la question du serveur de dev est restée sans réponse (${w.note ?? 'dialogue fermé'}) : preuve web non vérifiable, dis-le dans tes preuves.`
  if (w.etat === 'erreur' && w.note === NO_DEV_SERVER) {
    return 'revo-flow verif : aucun serveur de dev détecté (pas de script dev dans package.json) : preuve web impossible, juge non vérifiable.'
  }
  if (w.etat === 'erreur') return `revo-flow verif : le serveur n’a pas démarré (${w.note ?? 'erreur inconnue'}) : preuve web non vérifiable.`
  return 'revo-flow verif : le serveur de dev est arrêté : preuve web non vérifiable.'
}

/**
 * `verif web` : le serveur de dev de la preuve web. Un second appel attend la demande en cours et rend la même réponse ; prêt,
 * refusé ou en erreur, la réponse reste ; arrêté (fin de flow puis agent relancé, rechargement du mod), la demande repart, sauf
 * pour un flow arrêté par l'utilisateur.
 */
export async function webTool(cx: PorteCx, g: Gate, isStopped: boolean): Promise<string> {
  if (cx.opts.web === 'off') return 'revo-flow verif : preuve web désactivée (option web) ; juge non vérifiable ce qui demande le navigateur.'
  const w = webOf(g)
  if (!w.enCours && (w.etat === 'non-demande' || (w.etat === 'arrete' && !isStopped))) {
    w.enCours = true
    w.attente = startWeb(cx, g, w)
      .catch(async err => {
        if (w.etat === 'question' || w.etat === 'demarrage' || w.etat === 'non-demande') await setWeb(cx, g, { etat: 'erreur', note: errText(err) })
      })
      .finally(() => {
        w.enCours = false
      })
  }
  await w.attente
  return webAnswer(w)
}

/**
 * Détecte le serveur de dev, puis demande à l'utilisateur : port déjà pris, utiliser le serveur en marche (revo-flow n'arrête rien) ;
 * sinon, démarrer la commande. Rend quand l'issue est connue (pret, refuse ou erreur). Échap et -p : pas cette fois.
 */
async function startWeb(cx: PorteCx, g: Gate, w: GateWeb): Promise<void> {
  Object.assign(w, { url: undefined, existant: undefined, note: undefined, sortie: '', stop: undefined })
  const graph = await cx.graphOf(g.ref).catch(cx.avale('cache.graphe', null))
  const serveur = await devServerOf(cx, g.ref, graph)
  if (!serveur) return setWeb(cx, g, { etat: 'erreur', note: NO_DEV_SERVER })
  w.serveur = serveur
  const port = serveur.port
  const no = { headless: 'Pas cette fois', dismissed: 'Pas cette fois' }
  if (port !== undefined && (await portTaken(cx, port))) {
    await setWeb(cx, g, { etat: 'question' })
    const url = `http://localhost:${port}`
    const { answer, how } = await askGate(
      cx,
      g,
      `Le port ${port} est déjà pris : un serveur tourne sans doute. Utiliser ${url} pour la preuve web ? (revo-flow n’arrête rien)`,
      ['Utiliser', 'Pas cette fois'],
      no,
      'Preuve web : utiliser le serveur déjà en marche ?',
    )
    // Arrêtée pendant la question (fin de flow, porte remplacée) : rien ne change.
    if (w.etat !== 'question') return
    return setWeb(cx, g, answer === 'Utiliser' ? { etat: 'pret', existant: true, url } : noAnswer(how))
  }
  await setWeb(cx, g, { etat: 'question' })
  const commande = commandeText(serveur)
  const { answer, how } = await askGate(
    cx,
    g,
    `Démarrer « ${commande} » pour ${g.ref.nom}${port !== undefined ? ` (port ${port})` : ''} ? Le vérificateur l’ouvrira dans le navigateur pour la preuve web.`,
    ['Démarrer', 'Pas cette fois'],
    no,
    'Preuve web : démarrer le serveur de dev ?',
  )
  if (w.etat !== 'question') return
  if (answer !== 'Démarrer') return setWeb(cx, g, noAnswer(how))
  await setWeb(cx, g, { etat: 'demarrage' })
  await spawnServer(cx, g, w, serveur)
}

/**
 * Lance le serveur de dev ($.process.spawn, cmd /c sous Windows) et lit sa sortie en fond (une boucle sur l'itérateur, comme
 * for await) : URL annoncée → pret ; port pris dans la sortie, processus mort ou 90 s sans URL → erreur (le processus est arrêté).
 * Rend quand l'issue est connue ; la lecture continue ensuite (quitter la boucle tuerait le serveur). Jamais d'exception.
 */
async function spawnServer(cx: PorteCx, g: Gate, w: GateWeb, serveur: WebServeur): Promise<void> {
  const os = (await cx.isWindows()) ? 'windows' : 'posix'
  let proc: unknown
  try {
    proc = await cx.spawn({ argv: withShell(serveur.argv, os), cwd: g.ref.racine })
  } catch (err) {
    return setWeb(cx, g, { etat: 'erreur', note: `lancement impossible : ${errText(err)}` })
  }
  const it = iteratorOf(proc)
  if (!it) return setWeb(cx, g, { etat: 'erreur', note: 'lancement impossible : sortie du serveur illisible' })
  let isStopped = false
  // Fermer l'itérateur tue le processus (cc:3603-3605), kill en plus s'il existe ; rien n'est attendu : un itérateur dont un next()
  // est en suspens peut ne rendre la main qu'à la sortie suivante, et l'arrêt ne doit jamais retenir la fin du flow.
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
  w.stop = stop
  // Arrêtée pendant le lancement (fin de flow, porte remplacée) : le serveur ne reste pas.
  if (w.etat !== 'demarrage') {
    await stop()
    return
  }
  await new Promise<void>(resolve => {
    let isSettled = false
    let timer: { cancel?: () => void } | undefined
    const settle = async (patch: Partial<GateWeb>, kill = false) => {
      if (isSettled) return
      isSettled = true
      timer?.cancel?.()
      if (kill) await stop()
      await setWeb(cx, g, patch)
      resolve()
    }
    timer = cx.after(WEB_ATTENTE_MS, () => void settle({ etat: 'erreur', note: `pas d’URL annoncée en ${Math.round(WEB_ATTENTE_MS / 1000)} s` }, true)) as unknown as
      | { cancel?: () => void }
      | undefined
    void (async () => {
      try {
        for (;;) {
          const r = await it.next()
          if (r.done) break
          w.sortie = (w.sortie + chunkText(r.value)).slice(-WEB_SORTIE_MAX)
          if (isSettled) continue
          const url = urlFromOutput(w.sortie)
          if (url) await settle({ etat: 'pret', url })
          // « Port 3000 is in use, trying another one » n'est pas fatal : l'URL qui suit l'emporte (le délai couvre le reste).
          else if (portFatalInOutput(w.sortie)) await settle({ etat: 'erreur', note: portNote(serveur) }, true)
        }
      } catch {
        // la sortie est perdue : le processus aussi
      }
      if (isStopped) return
      isStopped = true
      const note = `le serveur s’est arrêté : ${lastLine(w.sortie)}`
      if (!isSettled) await settle({ etat: 'erreur', note })
      // Mort après avoir annoncé son URL : la preuve web n'a plus de serveur, les outils du navigateur sont refusés.
      else if (w.etat === 'pret' && !w.existant) await setWeb(cx, g, { etat: 'erreur', note })
    })().catch(cx.avale('web.processus'))
  })
}

/** La note d'un port pris annoncé par le serveur lui-même (EADDRINUSE…). */
const portNote = (s: WebServeur) => (s.port !== undefined ? `port ${s.port} déjà pris` : 'port déjà pris')

/**
 * Arrête le serveur de dev lancé par revo-flow (jamais un serveur déjà en marche) : fin de flow, Tout arrêter, flow abandonné, porte
 * remplacée. Prêt, en question ou en démarrage : arrete ; refuse, erreur et non-demande restent. Jamais d'exception.
 */
export async function stopWeb(cx: PorteCx, g: Gate | undefined) {
  const w = g?.web
  if (!g || !w) return
  try {
    if (!w.existant) await w.stop?.()
  } catch {
    // arrêt au mieux : le serveur meurt aussi avec le module
  }
  w.stop = undefined
  if (PREUVE_CLOSE.has(w.etat)) return
  w.etat = 'arrete'
  await setView(cx, g, { web: webView(g) }).catch(cx.avale('web.vue'))
}

/**
 * Une capture d'écran du vérificateur pendant la preuve web : le PNG du résultat (extractPng), en base64 dans les sorties du flow
 * (capture-n.png.txt : $.fs n'écrit que du texte), puis décodé à côté en capture-n.png au mieux (certutil, base64 -d) ; le .png est
 * retenu s'il existe, sinon le .txt. Jamais d'exception.
 */
export async function keepCapture(cx: PorteCx, ran: unknown) {
  try {
    const g = cx.gate()
    const flow = await cx.flow()
    // La preuve ouverte : mobile (outils mobile-mcp) ou web (navigateur) ; un projet a l'une ou l'autre.
    const w = g?.mobile?.etat === 'pret' ? g.mobile : g?.web?.etat === 'pret' ? g.web : undefined
    if (!g || !w || !flow || flow.id !== g.flowId) return
    const b64 = extractPng(ran)
    if (!b64) return
    // Le numéro est pris avant toute attente : deux captures en même temps n'écrivent pas le même fichier.
    w.prises = Math.max(w.prises ?? 0, w.captures.length) + 1
    const txt = capturePath((await verifIoOf(cx, g)).sorties, w.prises)
    await cx.fs.write(txt, b64)
    let kept = txt
    const png = txt.replace(/\.txt$/, '')
    // Sans shell : certutil (-f : écrase un fichier resté d'un essai précédent) ; ailleurs base64 de macOS, sinon openssl (-A : base64
    // sur une seule ligne). Le premier qui écrit le .png l'emporte.
    const tries = (await cx.isWindows())
      ? [['certutil', '-f', '-decode', txt, png]]
      : [
          ['base64', '-d', '-i', txt, '-o', png],
          ['openssl', 'base64', '-d', '-A', '-in', txt, '-out', png],
        ]
    for (const argv of tries) {
      try {
        const r = await cx.run(argv, { timeoutMs: 15_000 })
        if (r.exitCode === 0 && (await cx.fs.exists(png).catch(() => false))) {
          kept = png
          break
        }
      } catch {
        // essai suivant ; à défaut le .txt suffit : le panneau et le rapport le lisent
      }
    }
    w.captures.push(kept)
    await setView(cx, g, w === g.mobile ? { mobile: mobileView(g) } : { web: webView(g) })
  } catch (err) {
    cx.avale('web.capture')(err)
    // une capture perdue ne gêne jamais l'outil
  }
}
