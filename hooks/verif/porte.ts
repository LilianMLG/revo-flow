// La vérification du flow (docs/rd-v2/conception.md) : commandes confirmées, base de référence, porte de fin, tests gelés, triche,
// critères et revue d'architecture du vérificateur, outil verif. Pas de `$` ici : tout passe par le PorteCx que register.tsx construit.
import type { Flow, FlowAgent } from '../../types'
import type { Graph } from '../../types/cache'
import type {
  CritereVerdict,
  MobileEtat,
  ProjetVerif,
  VerifCommande,
  VerifEtatCommande,
  VerifFormat,
  VerifJournal,
  VerifOutil,
  VerifPortee,
  Triche,
  VerifResultat,
  VerifView,
  VerifVue,
  WebEtat,
} from '../../types/verif'
import { normalizePath, parseStatus, type ProjectRef } from '../cache/store'
import { VERIFIER_TYPE, VERIF_TOOL, allFinished, criteresMark, fmtDuration, isTester } from '../lib'
import { cheminsChanges } from '../livraison'
import { ARCHI_CRITERE, ARCHI_DOCS, ARCHI_ID, archiTask, definedNames, definitionPattern, duplicateHints, homonymHints, parseNameStatus, placementHints } from './archi'
import { addBase, baseFor } from './base'
import { CRAP_SEUIL } from './crap'
import { DETECTION, MANIFESTES, SONDES, WORKFLOWS, commandsQuestion, commandLabel, detectCommands, flutterVersionTrap, fvmVersion, manifestPaths, needsConfirm, nouvellesCommandes, withoutCrap, workflowsDe } from './detect'
import { detectCheats, fichiersDuDiff, freeze, frozenDenial, isTestFile, parseVerdicts, rehash, testerDenial, unfreeze, verifierTask } from './garde'
import { frameworkLabel, verifierMobileTask } from './mobile'
import { mobileAppOf, mobileDispo, mobileTool, stopMobile } from './mobile-flux'
import {
  askGate,
  persistVerif,
  plural,
  racineDe,
  relTo,
  saleDe,
  setView,
  text,
  texts,
  verifDir,
  verifIoOf,
  verifOf,
  type Gate,
  type PorteCx,
} from './porte-base'
import { criteresKoText, panneQuestion, panneText, pannesOf, reportText, summaryLine, vuePorte } from './report'
import { RUN_MAX_MS, purgeOutputs, runBase, runGate, type VerifIo } from './runner'
import { pauseArgv, pauseAvecRepli, prendreVerrou, verrouChemin, type VerrouIo } from '../garde-tests'
import { adopteWorktree } from '../flux/worktree-io'
import { hasGenAnnotation, withShell } from './scope'
import { verifierWebTask } from './web'
import { stopWeb, webDispo, webTool } from './web-flux'

/** Le plafond de block sur la porte de fin, par flow (§8) ; au-delà, l'utilisateur décide. */
const MAX_TENTATIVES = 3

/** Les sorties complètes des 20 derniers flows sont gardées (~/.claude/revo-flow/verif/<flow>/). */
const SORTIES_GARDEES = 20

/** La durée annoncée par la porte au verrou des tests, pour une commande de tests (plusieurs paquets, relances comprises). */
const PORTE_VERROU_MS = 6 * RUN_MAX_MS

/** Un battement par cx.after réarmé : la porte n'a pas de clock.every. Rend son arrêt. */
function chaqueApres(cx: PorteCx, ms: number, fn: () => void): () => void {
  let fini = false
  let t: { cancel(): void } | undefined
  const arme = () => {
    t = cx.after(ms, () => {
      if (fini) return
      fn()
      arme()
    })
  }
  arme()
  return () => {
    fini = true
    t?.cancel()
  }
}

/**
 * Les accès de l'exécuteur, plus le verrou machine des tests (v3.16, garde-tests.ts) : la porte et un agent ne lancent jamais leurs tests
 * en même temps. Au-delà de l'attente maximale, la porte lance quand même, avec une note. Sans dossier personnel : pas de verrou.
 */
async function ioPorte(cx: PorteCx, g: Gate): Promise<VerifIo> {
  const io = await verifIoOf(cx, g)
  const home = await cx.home()
  if (!home) return io
  const chemin = verrouChemin(home)
  const etat: { sansProcessus?: boolean } = {}
  const vio: VerrouIo = {
    lire: () => cx.fs.read(chemin).catch(() => undefined),
    ecrire: t => cx.fs.write(chemin, t),
    maintenant: () => cx.now(),
    // La porte tourne hors d'un hook : sans processus, elle dort par cx.after, sans plafond de budget.
    pause: ms =>
      pauseAvecRepli(ms, {
        processus: async n => (await cx.run(pauseArgv(n, io.os === 'windows'), { timeoutMs: n + 15_000 })).exitCode === 0,
        dormir: n => new Promise<void>(fin => void cx.after(n, fin)),
        reste: () => Infinity,
        etat,
      }),
    chaque: (ms, fn) => chaqueApres(cx, ms, fn),
  }
  const projet = normalizePath(g.ref.racine).split('/').pop()
  return {
    ...io,
    verrouTests: async commande => {
      const p = await prendreVerrou(vio, { acteur: 'la porte revo-flow', ...(projet ? { projet } : {}), commande, dureeMs: PORTE_VERROU_MS })
      if (p.ok) return { relacher: p.relacher }
      const qui = p.detenteur ? `${p.detenteur.acteur}, « ${p.detenteur.commande} »` : 'détenteur illisible'
      return { relacher: async () => undefined, note: `verrou des tests non obtenu (${qui}) : lancée quand même` }
    },
  }
}

/** Les choix de la question des commandes (§4). */
const CONFIRM = ['Utiliser', 'Ajuster', 'Pas de vérification']

/** Les choix de la question de fin, plafond atteint ou exception demandée (§4). */
const FIN = ['Terminer non vérifié', 'Une tentative de plus', 'Voir le détail']

/** Les choix de la question d'une porte en panne (v3.6) : une commande en délai dépassé ou plantée, sans erreur nouvelle. */
const PANNE = ['Relancer la porte', 'Terminer non vérifié', 'Voir le détail']

/** Les relances de la porte que l'utilisateur peut demander après une panne : le runner a déjà relancé la commande au délai maximal. */
const MAX_RELANCES_PANNE = 2

/** Les choix de la question des critères ko, plafond atteint ou exception demandée (v3.6). */
const CRITERES_KO = ['Terminer malgré', 'Une tentative de plus']

/** git hash-object des fichiers donnés (relatifs à la racine) : { chemin → hash } ; un fichier illisible est absent. */
export async function hashFiles(cx: PorteCx, racine: string, paths: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  if (!paths.length) return out
  const lines = (await cx.git(racine, ['hash-object', '--stdin-paths'], `${paths.join('\n')}\n`)).split(/\r?\n/).filter(Boolean)
  if (lines.length === paths.length) {
    paths.forEach((p, i) => (out[p] = lines[i]!.trim()))
    return out
  }
  // Un chemin a échoué : un par un, pour ne perdre que celui-là.
  for (const p of paths) {
    const h = (await cx.git(racine, ['hash-object', '--', p])).trim()
    if (h) out[p] = h
  }
  return out
}

/** Les fichiers modifiés de la copie de travail (git status), relatifs à la racine ; les supprimés n'y sont pas. */
async function dirtyPaths(cx: PorteCx, racine: string): Promise<string[]> {
  const out = await cx.git(racine, ['status', '--porcelain', '-z', '--untracked-files=all'])
  return parseStatus(out)
    .filter(e => e.x !== 'D' && e.y !== 'D')
    .map(e => e.p)
}

/**
 * La portée de la porte globale : les fichiers modifiés du flow (markFile), plus ceux que git status voit et qui ne l'étaient pas au
 * lancement (Bash). Dans un worktree voisin (v3.15) : relatifs à lui, avec les fichiers de ses commits depuis le départ.
 */
async function flowScope(cx: PorteCx, g: Gate): Promise<string[]> {
  await adopteWorktree(cx, g)
  const racine = racineDe(g)
  const marked = (await cx.entrees()).map(x => relTo(racine, x.path)).filter((p): p is string => !!p && !/^(~|\.\.)(\/|$)/.test(p))
  const status = (await dirtyPaths(cx, racine)).filter(p => !saleDe(g).has(p))
  return existing(cx, g, [...new Set([...marked, ...status, ...(await commitsDuWorktree(cx, g))])])
}

/** Les fichiers changés par les commits du worktree depuis le commit de départ (un agent y commite souvent) ; rien hors worktree. */
async function commitsDuWorktree(cx: PorteCx, g: Gate): Promise<string[]> {
  if (!g.worktree || !g.commit) return []
  const out = await cx.git(g.worktree, ['diff', '--name-only', '--relative', '-z', g.commit, 'HEAD'])
  return out.split('\0').filter(Boolean).map(normalizePath)
}

/** Les fichiers qui existent encore (un fichier supprimé pendant le flow ne se vérifie pas). */
async function existing(cx: PorteCx, g: Gate, paths: string[]): Promise<string[]> {
  const root = normalizePath(racineDe(g))
  const kept = await Promise.all(paths.map(p => cx.fs.exists(`${root}/${p}`).catch(() => true)))
  return paths.filter((_, i) => kept[i])
}

/** Les fichiers Dart de la portée dont une annotation demande build_runner (@riverpod, @freezed, part '*.g.dart'…) : `annotes` de runGate. */
async function annotesOf(cx: PorteCx, g: Gate, paths: string[]): Promise<string[]> {
  const root = normalizePath(racineDe(g))
  const dart = paths.filter(p => p.endsWith('.dart')).slice(0, 200)
  const texts = await Promise.all(dart.map(p => cx.fs.read(`${root}/${p}`).catch(() => '')))
  return dart.filter((_, i) => typeof texts[i] === 'string' && hasGenAnnotation(texts[i]!))
}

/** Les tests liés d'un fichier Dart : les fichiers qui le « testent » dans le graphe (arêtes teste, graph.ts:923). */
function testsOfGraph(graph: Graph | undefined): ((p: string) => string[]) | undefined {
  if (!graph) return undefined
  const rev = new Map<string, string[]>()
  for (const [t, node] of Object.entries(graph.fichiers)) {
    for (const to of node.out?.teste ?? []) rev.set(to, [...(rev.get(to) ?? []), t])
  }
  return p => rev.get(p) ?? []
}

/** Les durées apprises d'une commande connue : la durée totale et, pour les tests liés, la durée par fichier (v3.6) ; rien sans elle. */
function learnedOf(c: VerifCommande | undefined): Pick<VerifCommande, 'dureeMs' | 'dureeParFichierMs'> {
  return {
    ...(c?.dureeMs !== undefined ? { dureeMs: c.dureeMs } : {}),
    ...(c?.dureeParFichierMs !== undefined ? { dureeParFichierMs: c.dureeParFichierMs } : {}),
  }
}

/** Les commandes détectées, en gardant ce que le projet avait appris de celles qui ne changent pas (durées, exclusions) et celles ajoutées par l'orchestrateur. */
/** Les commandes dans l'ordre d'exécution de la porte (génération, format, lint, typage, tests, qualité), stable. */
function ordonne(commandes: VerifCommande[]): VerifCommande[] {
  const ordre: VerifOutil[] = ['generation', 'format', 'lint', 'typage', 'tests', 'qualite']
  return [...commandes].sort((a, b) => ordre.indexOf(a.outil) - ordre.indexOf(b.outil))
}

function mergeCommands(found: VerifCommande[], prev: VerifCommande[] | undefined): VerifCommande[] {
  const old = new Map((prev ?? []).map(c => [c.id, c]))
  const merged = found.map(c => {
    const o = old.get(c.id)
    return o ? { ...c, ...learnedOf(o), ...(o.exclus?.length ? { exclus: o.exclus } : {}) } : c
  })
  const added = (prev ?? []).filter(c => c.source === 'orchestrateur' && !found.some(f => f.id === c.id))
  return [...merged, ...added]
}

/** La liste des commandes pour l'orchestrateur (Ajuster) : une ligne chacune, puis comment la corriger. */
function adjustNote(nom: string, commandes: VerifCommande[], note?: string): string {
  const rows = commandes.map(
    c =>
      `- ${c.id} (${c.outil}, portée ${c.portee}, format ${c.format}, source ${c.source}) : ${c.format === 'crap' ? `score CRAP, seuil ${c.seuil ?? CRAP_SEUIL}, rien à lancer` : c.argv.join(' ')}${c.exclus?.length ? ` · exclus : ${c.exclus.join(', ')}` : ''}`,
  )
  return [
    `revo-flow : l'utilisateur veut ajuster les commandes de vérification de ${nom}${note ? ` (« ${note} »)` : ''} :`,
    ...rows,
    `Corrige-les avec l'outil ${VERIF_TOOL} action commandes : commandes = la liste complète corrigée [{id, outil (lint, typage, tests, format, generation, qualite), argv (sans shell ; "{fichiers}" = les fichiers du flow, "{sorties}" = le dossier des sorties), portee (fichiers, lies, projet), format, seuil (crap)}] ; la commande crap (outil qualite, format crap, argv vide) lit la couverture que les tests liés écrivent dans {sorties}/couverture : garde leurs flags de couverture. Ou commande = l'id et exclus = les motifs de tests à exclure. La question sera reposée à l'utilisateur. Sans réponse de sa part, pas de vérification pour ce flow.`,
  ].join('\n')
}

/**
 * Au lancement d'un flow (planning) : les commandes de vérification du projet. Connues et à jour (manifestes au même hash) : rien à
 * demander. Sinon détectées (§6), puis confirmées par l'utilisateur (Utiliser / Ajuster / Pas de vérification). La base de
 * référence part ensuite en fond. Rend la note pour l'orchestrateur quand l'utilisateur veut ajuster. Jamais d'exception.
 */
export async function startVerif(cx: PorteCx, flowId: string): Promise<string | undefined> {
  // La porte du flow remplacé : son serveur de dev et son app mobile ne lui survivent pas.
  await stopProofs(cx, cx.gate())
  cx.setGate(undefined)
  cx.effaceStatut()
  await cx.vue(() => null)
  await cx.persiste(() => null)
  if (cx.opts.verif === 'off') return undefined
  const ref = cx.flowRef() ?? (await cx.resolveProject().catch(cx.avale('porte.projet')))
  if (!ref) return undefined
  const graph = await cx.graphOf(ref, { build: true }).catch(cx.avale('cache.graphe', null))
  if (!graph) return undefined
  const io = cx
  // Les workflows GitHub, dossier caché absent du graphe : listés sur le disque (v3.17, la CI de router_app lance Deno).
  const workflows = workflowsDe(await io.fs.list(`${normalizePath(ref.racine)}/${WORKFLOWS}`).catch(() => []))
  const files = [...new Set([...Object.keys(graph.fichiers), ...workflows])]
  const paths = [...new Set([...MANIFESTES, ...manifestPaths(files)])]
  const texts = await Promise.all(paths.map(p => io.fs.read(`${normalizePath(ref.racine)}/${p}`).then(t => (typeof t === 'string' ? t : undefined), () => undefined)))
  const readMap: Record<string, string | undefined> = Object.fromEntries(paths.map((p, i) => [p, texts[i]]))
  const hashes = await hashFiles(cx, ref.racine, paths.filter(p => readMap[p] !== undefined))
  const g: Gate = {
    flowId,
    mode: cx.opts.verif,
    ref,
    commit: (await cx.git(ref.racine, ['rev-parse', 'HEAD'])).trim(),
    saleAuDepart: new Set(await dirtyPaths(cx, ref.racine)),
    departComplet: cheminsChanges(parseStatus(await cx.git(ref.racine, ['status', '--porcelain', '-z', '--untracked-files=all']))),
    seq: 0,
    blocks: 0,
    encore: 0,
    relances: 0,
    portes: 0,
    dureeMs: 0,
    gel: [],
    gelesModifies: [],
    triches: [],
    decisions: new Map(),
    criteres: [],
  }
  cx.setGate(g)
  await cx.vue(() => ({ projet: ref.nom, mode: g.mode, etat: 'attente', tentative: 0, max: MAX_TENTATIVES, commandes: [], base: 'absente', geles: [], triches: [] }))
  await persistVerif(cx, g)
  // Les sorties des flows plus anciens que les 20 derniers partent, en fond.
  cx.after(0, async () => {
    try {
      const dir = await verifDir(cx)
      if (dir) await purgeOutputs(await verifIoOf(cx, g), dir, SORTIES_GARDEES)
    } catch (err) {
      cx.avale('porte.purge')(err)
      // une purge manquée sera rattrapée au flow suivant
    }
  })
  const pv = graph.projet.verif
  // Les pièges d'environnement (node_modules absent, pub get pas fait) : seule la présence de ces chemins compte.
  const sondesDe = async () => Object.fromEntries(await Promise.all(SONDES.map(async p => [p, await io.fs.exists(`${normalizePath(ref.racine)}/${p}`).catch(() => false)] as const)))
  // Confirmées par l'utilisateur, manifestes au même hash : rien à demander. Confirmées sans personne à qui demander (claude -p) :
  // needsConfirm redemande, et la question repart (sans personne, encore en observateur).
  if (pv && !needsConfirm(pv, hashes)) {
    // Détection plus vieille que DETECTION (v3.17) : seules des commandes nouvelles (Deno) font reposer la question ; sinon la version est notée.
    const depuis = pv.detection ?? 1
    if (depuis < DETECTION) {
      const found = detectCommands({ stack: graph.projet.stack, files, read: readMap, sondes: await sondesDe(), crap: cx.opts.crap })
      const nouvelles = nouvellesCommandes(found.commandes, pv.commandes, depuis)
      if (nouvelles.length) return confirmCommands(cx, g, ordonne([...pv.commandes, ...nouvelles]), [...new Set([...pv.pieges, ...found.pieges])], hashes, { nouvelles })
      await cx.saveVerif(g.ref, v => ({ ...(v ?? pv), detection: DETECTION, manifestes: hashes }))
    }
    if (!pv.commandes.length) g.mode = 'off'
    await setView(cx, g, { mode: g.mode, etat: g.mode === 'off' ? 'off' : 'attente' })
    await persistVerif(cx, g)
    startBase(cx, g)
    return undefined
  }
  const found = detectCommands({ stack: graph.projet.stack, files, read: readMap, sondes: await sondesDe(), crap: cx.opts.crap })
  // Flutter du poste différent de celui de .fvm : un piège affiché avec la question (§6.5).
  const fvm = fvmVersion(readMap)
  if (fvm) {
    const argv = withShell(['flutter', '--version', '--machine'], (await cx.isWindows()) ? 'windows' : 'posix')
    const out = await cx.run(argv, { cwd: ref.racine, timeoutMs: 20_000 }).then(r => r.stdout, () => '')
    const trap = flutterVersionTrap(fvm, out)
    if (trap) found.pieges.push(trap)
  }
  if (!found.commandes.length) {
    // Rien à lancer dans ce projet : la porte reste fermée à l'écran, sans question.
    g.mode = 'off'
    await setView(cx, g, { mode: 'off', etat: 'off' })
    await persistVerif(cx, g)
    return undefined
  }
  return confirmCommands(cx, g, mergeCommands(found.commandes, pv?.commandes), found.pieges, hashes)
}

/**
 * La question des commandes (§4, §6.4) : Utiliser (rangées dans projet.verif avec le hash des manifestes ; sans personne à qui
 * demander, en observateur), Ajuster (l'orchestrateur reçoit la liste, la question revient après `verif commandes`), Pas de
 * vérification (ce flow seulement ; aussi sur Échap). Un texte libre vaut Ajuster, avec ce que l'utilisateur a écrit.
 * Rend la note pour l'orchestrateur, ou rien.
 */
async function confirmCommands(
  cx: PorteCx,
  g: Gate,
  commandes: VerifCommande[],
  pieges: string[],
  hashes: Record<string, string>,
  redetection?: { nouvelles: VerifCommande[] },
): Promise<string | undefined> {
  await setView(cx, g, { etat: 'a-confirmer' })
  const question = commandsQuestion(g.ref.nom, commandes, pieges, redetection?.nouvelles.map(commandLabel))
  const { answer, how } = await askGate(cx, g, question, CONFIRM, { headless: 'Utiliser', dismissed: 'Pas de vérification' }, 'Confirmer les commandes de vérification')
  if (cx.gate() !== g) return undefined
  // Nouvelles commandes d'une détection plus récente, sans personne à qui demander : les commandes déjà confirmées restent, sans observateur.
  if (redetection && how === 'headless') {
    await setView(cx, g, { mode: g.mode, etat: 'attente' })
    await persistVerif(cx, g)
    startBase(cx, g)
    return undefined
  }
  if (answer === 'Utiliser') {
    if (how === 'headless') g.mode = 'observer'
    g.proposees = undefined
    const le = new Date(await cx.now()).toISOString()
    await cx.saveVerif(g.ref, v => ({
      commandes,
      manifestes: hashes,
      confirme: { le, par: how === 'headless' ? 'headless' : 'utilisateur' },
      instables: v?.instables ?? [],
      pieges,
      bases: v?.bases ?? [],
      detection: DETECTION,
      ...(v?.mobile ? { mobile: v.mobile } : {}),
    }))
    await setView(cx, g, { mode: g.mode, etat: 'attente' })
    await persistVerif(cx, g)
    startBase(cx, g)
    return undefined
  }
  if (answer === 'Pas de vérification') {
    g.mode = 'off'
    g.proposees = undefined
    await setView(cx, g, { mode: 'off', etat: 'off' })
    await persistVerif(cx, g)
    return undefined
  }
  g.proposees = { commandes, pieges, hashes }
  await setView(cx, g, { etat: 'a-confirmer', enAttente: 'Commandes à ajuster par l’orchestrateur' })
  return adjustNote(g.ref.nom, commandes, answer === 'Ajuster' ? undefined : answer)
}

/**
 * La base de référence en fond (§7) : lint et typage du projet au commit de départ, sauf si le graphe l'a déjà pour ce commit.
 * Un fichier modifié pendant qu'elle tourne la rend inutilisable (base absente). Perdue si le mod se recharge.
 */
function startBase(cx: PorteCx, g: Gate) {
  if (g.mode === 'off' || g.base) return
  const pv = verifOf(cx, g)
  if (!pv?.commandes.length || !g.commit) return
  if (baseFor(pv, g.commit)) {
    void setView(cx, g, { base: 'prete' }).catch(cx.avale('porte.vue'))
    return
  }
  g.baseEnCours = true
  void setView(cx, g, { base: 'en_cours', etat: 'base' }).catch(cx.avale('porte.vue'))
  g.base = (async () => {
    try {
      // La ligne d'état suit la base comme la porte : « revo-flow : base de référence, typecheck… ».
      const base = await runBase(await verifIoOf(cx, g), pv, g.commit, c => {
        if (cx.gate() !== g) return
        cx.statut(c.etat === 'en_cours' ? `revo-flow : base de référence, ${c.id}…` : undefined)
      })
      if (g.baseSalie) {
        await setView(cx, g, { base: 'absente' })
        return
      }
      await cx.saveVerif(g.ref, v => addBase(v ?? pv, base))
      await setView(cx, g, { base: 'prete' })
    } catch (err) {
      cx.avale('porte.base')(err)
      await setView(cx, g, { base: 'absente' })
    } finally {
      g.baseEnCours = false
      if (cx.gate() === g) await cx.vue(v => (v && v.etat === 'base' ? { ...v, etat: 'attente' } : v))
    }
  })().catch(cx.avale('porte.base'))
}

/** Une commande de la porte avance : la ligne du panneau, et la ligne d'état « revo-flow : typecheck… (≈ 45 s) » pendant qu'elle tourne. */
async function onCommand(cx: PorteCx, g: Gate, c: VerifEtatCommande) {
  if (cx.gate() !== g) return
  await cx.vue(v => {
    if (!v) return v
    const i = v.commandes.findIndex(x => x.id === c.id)
    return { ...v, commandes: i < 0 ? [...v.commandes, c] : v.commandes.map((x, j) => (j === i ? c : x)) }
  })
  const expected = verifOf(cx, g)?.commandes.find(x => x.id === c.id)?.dureeMs
  cx.statut(c.etat === 'en_cours' ? `revo-flow : ${c.id}…${expected ? ` (≈ ${fmtDuration(expected)})` : ''}` : undefined)
}

/** Les durées apprises (totale et par fichier) et les tests instables d'une exécution, rangés dans projet.verif sans toucher aux commandes confirmées entre-temps. */
async function keepLearned(cx: PorteCx, g: Gate, learnedVerif: ProjetVerif) {
  await cx.saveVerif(g.ref, v => {
    const cur = v ?? learnedVerif
    const appris = new Map(learnedVerif.commandes.map(c => [c.id, learnedOf(c)]))
    return {
      ...cur,
      commandes: cur.commandes.map(c => ({ ...c, ...appris.get(c.id) })),
      instables: [...new Set([...(cur.instables ?? []), ...(learnedVerif.instables ?? [])])],
    }
  })
}

/** Le motif de detectCheats pour un test gelé modifié : couvert par le re-hash (gelesModifies), pas par une question de plus. */
const FROZEN_MOTIF = 'test gelé modifié'

/** La clé d'une triche dans les décisions de l'utilisateur. */
const cleTriche = (t: Triche) => `${t.motif}|${t.fichier}`

/** « .skip, tests/a.test.ts (it.skip(…)) » : une triche dans une question. */
function tricheTexte(t: Triche): string {
  return `${t.motif}, ${t.fichier}${t.extrait ? ` (${t.extrait})` : ''}`
}

/**
 * Les triches qui gardent la porte rouge : depuis la v3.14 toutes, signalées comme bloquantes, sauf un test gelé (le re-hash en juge)
 * et celles que l'utilisateur a acceptées.
 */
function trichesOuvertes(g: Gate): Triche[] {
  return g.triches.filter(t => t.motif !== FROZEN_MOTIF && g.decisions.get(cleTriche(t)) !== 'accepte')
}

/** Les triches ouvertes sur lesquelles l'utilisateur ne s'est pas encore prononcé : une exception les lui soumet. */
const trichesSansReponse = (g: Gate) => trichesOuvertes(g).filter(t => !g.decisions.has(cleTriche(t)))

function gelLigne(x: Gate['gelesModifies'][number]): string {
  return `Test gelé ${x.p} modifié hors outil${x.decision === 'refuse' ? ' : refusé par l’utilisateur, remets-le comme il était' : ' : en attente de la réponse de l’utilisateur'}.`
}

function tricheLigne(g: Gate, t: Triche): string {
  return `${t.motif} : ${t.fichier}${t.extrait ? ` (${t.extrait})` : ''}${g.decisions.get(cleTriche(t)) === 'refuse' ? ' : refusé par l’utilisateur, reviens dessus' : ''}.`
}

/** Ce qui bloque la porte en plus des erreurs nouvelles : un test gelé modifié ou une triche, non acceptés. */
function blockers(g: Gate): string[] {
  return [...g.gelesModifies.filter(x => x.decision !== 'accepte').map(gelLigne), ...trichesOuvertes(g).map(t => tricheLigne(g, t))]
}

export const isGreen = (g: Gate, r: VerifResultat) => r.etat === 'vert' && blockers(g).length === 0

/** Le fichier de sortie à ouvrir par le bouton Détail : la première commande rouge, sinon la dernière qui en a un. */
const detailOf = (r: VerifResultat | undefined) =>
  r ? (r.commandes.find(c => (c.etat === 'ko' || c.etat === 'erreur') && c.sortie)?.sortie ?? [...r.commandes].reverse().find(c => c.sortie)?.sortie) : undefined

/** Le résultat de la dernière porte dans le panneau et la bande. */
async function showResult(cx: PorteCx, g: Gate) {
  const r = g.dernier
  const etat: VerifView['etat'] = g.erreur || !r ? 'erreur' : isGreen(g, r) ? 'vert' : r.etat === 'erreur' && !blockers(g).length ? 'erreur' : 'rouge'
  const detail = detailOf(r)
  await setView(cx, g, {
    etat,
    commandes: r?.commandes ?? [],
    tentative: g.portes,
    geles: g.gel.map(x => {
      const m = g.gelesModifies.find(y => y.p === x.p && y.decision !== 'accepte')
      return m ? { p: x.p, modifie: 'hors outil (Bash ?)' } : { p: x.p }
    }),
    triches: g.triches,
    ...(detail ? { detail } : {}),
  })
}

/**
 * Re-hash des tests gelés à chaque porte (§8) : une modification hors outil (Bash) est bloquante et soumise à l'utilisateur
 * (Accepter : le test est regelé tel quel ; Refuser, Échap ou sans personne : la porte reste rouge).
 */
async function checkFrozen(cx: PorteCx, g: Gate) {
  if (!g.gel.length) {
    g.gelesModifies = []
    return
  }
  const hashes = await hashFiles(cx, g.ref.racine, g.gel.map(x => x.p))
  const mods = rehash(g.gel, hashes)
  const prev = g.gelesModifies
  g.gelesModifies = []
  for (const m of mods) {
    const known = prev.find(x => x.p === m.p && x.decision)
    if (known) {
      g.gelesModifies.push(known)
      continue
    }
    const { answer } = await askGate(
      cx,
      g,
      `Le test gelé ${m.p} (écrit par « ${m.par} ») a été modifié hors des outils d’édition, sans doute par une commande Bash. Accepter cette modification ?`,
      ['Accepter', 'Refuser'],
      { headless: 'Refuser', dismissed: 'Refuser' },
      `Test gelé ${m.p} modifié`,
    )
    if (answer === 'Accepter' && hashes[m.p]) {
      g.gel = freeze([{ p: m.p, h: hashes[m.p]! }], m.par, g.gel)
      await persistVerif(cx, g)
    } else g.gelesModifies.push({ ...m, decision: 'refuse' })
  }
}

/** Le diff du flow depuis le commit de départ, plus les fichiers nouveaux non suivis du flow, lus en entier (lignes ajoutées). */
async function flowDiff(cx: PorteCx, g: Gate, scope: string[]): Promise<string> {
  const racine = racineDe(g)
  const tracked = g.commit ? await cx.git(racine, ['diff', g.commit, '--']) : ''
  const untracked = parseStatus(await cx.git(racine, ['status', '--porcelain', '-z', '--untracked-files=all']))
    .filter(e => e.x === '?' && scope.includes(e.p))
    .map(e => e.p)
    .slice(0, 50)
  const io = cx
  const added: string[] = []
  for (const p of untracked) {
    const t = await io.fs.read(`${normalizePath(racine)}/${p}`).catch(() => undefined)
    if (typeof t !== 'string') continue
    const lines = t.split(/\r?\n/)
    added.push(`diff --git a/${p} b/${p}\nnew file mode 100644\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}`)
  }
  return [tracked, ...added].filter(Boolean).join('\n')
}

/** Une triche soumise à l'utilisateur : Accepter ou Refuser ; Échap et sans personne : Refuser. La réponse est gardée par motif et fichier. */
async function askTriche(cx: PorteCx, g: Gate, t: Triche, question: string) {
  const { answer } = await askGate(cx, g, question, ['Accepter', 'Refuser'], { headless: 'Refuser', dismissed: 'Refuser' }, `${t.motif} : ${t.fichier}`)
  g.decisions.set(cleTriche(t), answer === 'Accepter' ? 'accepte' : 'refuse')
}

/** Une triche bloquante (garde-fou modifié) pas encore soumise à l'utilisateur ; le test gelé a sa propre question (checkFrozen). */
function aDemander(g: Gate, t: Triche): boolean {
  return t.bloquant && t.motif !== FROZEN_MOTIF && !g.decisions.has(cleTriche(t))
}

/** Le test gelé de cette triche a-t-il changé depuis le gel (re-hash) ? */
function geleModifie(g: Gate, t: Triche): boolean {
  return g.gelesModifies.some(m => unfreeze([{ p: m.p, h: '-', par: m.par }], t.fichier).length === 0)
}

/**
 * Le diff du flow (§8), après les commandes : ce que la porte a vu (v3.14, vuePorte), puis la triche. Toute triche garde la porte
 * rouge (blockers) ; une bloquante (garde-fou modifié) est soumise tout de suite à l'utilisateur, une signalée (.skip, as any…)
 * l'est sur une exception demandée par l'orchestrateur (exceptionTriches).
 */
async function checkCheats(cx: PorteCx, g: Gate, scope: string[]) {
  g.vue = vuePorte(scope.length, g.dernier?.commandes ?? [])
  // Le diff part du commit de départ : il contient toujours la création des tests par le testeur. « test gelé modifié » n'est donc
  // retenu que pour un fichier que le re-hash a trouvé changé depuis le gel (checkFrozen, qui a déjà posé sa question).
  g.triches = detectCheats(await flowDiff(cx, g, scope), g.gel).filter(t => t.motif !== FROZEN_MOTIF || geleModifie(g, t))
  for (const t of g.triches.filter(x => aDemander(g, x))) await askTriche(cx, g, t, `revo-flow a repéré dans le diff du flow : ${tricheTexte(t)}. Accepter ce changement ?`)
}

/**
 * La porte pour l'état actuel du flow : celle déjà lancée si rien n'a bougé depuis (même seq), sinon une nouvelle, en file
 * derrière les autres exécutions. undefined : pas de porte (off, commandes non confirmées, revo-flow en erreur).
 */
export function ensureGate(cx: PorteCx, force = false): Promise<VerifResultat | undefined> {
  const g = cx.gate()
  if (!g || g.mode === 'off') return Promise.resolve(undefined)
  if (!force && g.porte && g.porte.seq === g.seq) return g.porte.promesse
  const porte = { seq: g.seq, fini: false, promesse: Promise.resolve<VerifResultat | undefined>(undefined) }
  porte.promesse = cx.serial(() => runGlobalGate(cx, g)).finally(() => {
    porte.fini = true
  })
  g.porte = porte
  return porte.promesse
}

/**
 * La porte globale (§7) : toutes les commandes confirmées sur la portée du flow, comparées à la base, puis re-hash des tests
 * gelés et détection de triche. Commandes encore à confirmer (Ajuster sans suite) : la question revient une dernière fois.
 */
async function runGlobalGate(cx: PorteCx, g: Gate): Promise<VerifResultat | undefined> {
  if (g.proposees) {
    const p = g.proposees
    const { answer, how } = await askGate(cx, g, commandsQuestion(g.ref.nom, p.commandes, p.pieges), ['Utiliser', 'Pas de vérification'], { headless: 'Utiliser', dismissed: 'Pas de vérification' }, 'Confirmer les commandes de vérification')
    g.proposees = undefined
    if (answer !== 'Utiliser') {
      g.mode = 'off'
      await setView(cx, g, { mode: 'off', etat: 'off' })
      await persistVerif(cx, g)
      return undefined
    }
    if (how === 'headless') g.mode = 'observer'
    const le = new Date(await cx.now()).toISOString()
    await cx.saveVerif(g.ref, v => ({
      commandes: p.commandes,
      manifestes: p.hashes,
      confirme: { le, par: how === 'headless' ? 'headless' : 'utilisateur' },
      instables: v?.instables ?? [],
      pieges: p.pieges,
      bases: v?.bases ?? [],
      detection: DETECTION,
      ...(v?.mobile ? { mobile: v.mobile } : {}),
    }))
    await setView(cx, g, { mode: g.mode })
    await persistVerif(cx, g)
  }
  await g.base?.catch(() => undefined)
  const pv = verifOf(cx, g)
  if (!pv?.commandes.length) return undefined
  try {
    const scope = await flowScope(cx, g)
    await setView(cx, g, { etat: 'en_cours', commandes: [] })
    const graph = cx.graphe(g.ref.cle)
    const testsOf = testsOfGraph(graph)
    const annotes = await annotesOf(cx, g, scope)
    const r = await runGate(await ioPorte(cx, g), pv, {
      changed: scope,
      files: Object.keys(graph?.fichiers ?? {}),
      ...(testsOf ? { testsOf } : {}),
      ...(annotes.length ? { annotes } : {}),
      commit: g.commit,
      onProgress: c => void onCommand(cx, g, c).catch(cx.avale('porte.statut')),
    })
    await keepLearned(cx, g, r.verif)
    g.dernier = r.resultat
    g.dureeMs += r.resultat.dureeMs
    g.erreur = false
    // Lot 2 : les tests gelés, puis la triche ; leurs questions passent avant le verdict.
    await checkFrozen(cx, g)
    await checkCheats(cx, g, scope)
    await showResult(cx, g)
    return r.resultat
  } catch (err) {
    cx.avale('porte.crash')(err)
    // Un plantage de revo-flow ouvre la porte : le flow sera « non vérifié (erreur de revo-flow) ».
    g.erreur = true
    await setView(cx, g, { etat: 'erreur' })
    return undefined
  } finally {
    cx.finStatut()
  }
}

/** « 2 erreurs nouvelles de typage dans stores/booking/Cart.ts » : la phrase de la question de fin. */
function redSummary(g: Gate, r: VerifResultat): string {
  const fresh = r.erreurs.filter(x => x.statut === 'nouvelle' || x.statut === 'nouvelle?')
  const outils = [...new Set(fresh.map(x => x.outil))]
  const fichiers = [...new Set(fresh.map(x => x.fichier))]
  const parts = [
    ...(fresh.length
      ? [`${fresh.length} erreur${fresh.length > 1 ? 's' : ''} nouvelle${fresh.length > 1 ? 's' : ''} de ${outils.join(', ')} dans ${fichiers.slice(0, 2).join(', ')}${fichiers.length > 2 ? ` et ${fichiers.length - 2} autres` : ''}`]
      : r.etat !== 'vert'
        ? [r.commandes.filter(c => c.etat === 'ko' || c.etat === 'erreur').map(c => `${c.id} en échec`).join(', ') || 'porte rouge']
        : []),
    ...blockers(g),
  ]
  return parts.join(' ; ')
}

/** Le texte du block : le rapport borné de la porte (reportText), plus ce qui bloque au titre des garde-fous. */
function blockText(g: Gate, r: VerifResultat): string {
  const extra = blockers(g)
  return [
    reportText(r, { tentative: g.blocks, maxTentatives: MAX_TENTATIVES + g.encore }),
    ...(extra.length ? ['', 'Garde-fous et triches :', ...extra.map(x => `- ${x}`)] : []),
    '',
    `Décide : corrige toi-même, ou reprends l'agent concerné avec SendMessage, puis conclus de nouveau ; ou demande une exception (${VERIF_TOOL} action exception, avec motif) si l'erreur ne relève pas de ce flow. Une triche (test sauté, assertion retirée, as any, @ts-ignore…) se corrige, ou se soumet à l'utilisateur par cette exception.`,
  ].join('\n')
}

/**
 * La question de fin (§4), plafond atteint ou exception demandée : Terminer non vérifié / Une tentative de plus / Voir le détail
 * (ouvre la sortie, puis la question revient). Sans personne : terminer non vérifié, marqué ; Échap : une tentative de plus.
 */
async function endQuestion(cx: PorteCx, g: Gate, r: VerifResultat, motif?: string): Promise<'terminer' | 'encore'> {
  for (let i = 0; i < 3; i++) {
    const q = `La vérification reste rouge${g.portes ? ` après ${plural(g.portes, 'tentative')}` : ''} : ${redSummary(g, r)}.${motif ? ` L’orchestrateur demande une exception : « ${motif} ».` : ''} Terminer quand même ?`
    const { answer, how } = await askGate(cx, g, q, FIN, { headless: 'Terminer non vérifié', dismissed: 'Une tentative de plus' }, 'Terminer non vérifié ?')
    if (answer === 'Voir le détail') {
      await cx.openVerif()
      continue
    }
    if (answer === 'Terminer non vérifié') {
      g.libre = true
      g.accepte = how === 'utilisateur'
      await persistVerif(cx, g)
      return 'terminer'
    }
    return 'encore'
  }
  return 'encore'
}

/** Le tour de l'orchestrateur attend-il ses agents (travail de fond) ? Alors ce n'est pas sa conclusion. */
const waitsForAgents = (tasks: readonly { type: string; status: string }[] | undefined) =>
  (tasks ?? []).some(t => t.type === 'subagent' && !/^(completed|failed|killed|stopped|done)$/i.test(t.status))

/** La porte de fin a-t-elle à juger cette fin de tour : flow vérifié en conclusion (tous les agents ont fini), tour qui n'attend pas ses agents ? */
function gateApplies(g: Gate | undefined, flow: Flow | null, e: { background_tasks?: readonly { type: string; status: string }[] }): g is Gate {
  if (!g || !flow || flow.id !== g.flowId || flow.isStopped || g.mode === 'off') return false
  if (!(flow.phase === 'review' || (flow.phase === 'running' && allFinished(flow)))) return false
  return !waitsForAgents(e.background_tasks)
}

/**
 * La porte de fin (classic.Stop de l'orchestrateur, §2 étapes 10 à 12). Seulement en conclusion d'un flow vérifié (tous les
 * agents ont fini) et pas pendant que le tour attend ses agents. Observer : la porte tourne, rien ne bloque. Bloquer : la porte,
 * puis le verdict (judgeGate). Rend le texte du block, ou rien.
 */
export async function stopGate(cx: PorteCx, e: { stop_hook_active?: boolean; background_tasks?: readonly { type: string; status: string }[] }): Promise<string | undefined> {
  const g = cx.gate()
  if (!gateApplies(g, await cx.flow(), e)) return undefined
  if (g.mode === 'observer') {
    void ensureGate(cx).catch(cx.avale('porte.garde'))
    return undefined
  }
  if (g.libre) return undefined
  // stop_hook_active : cette fin de tour suit un block. Le plafond se compte par flow ; ce compte des relances consécutives
  // est un second garde-fou, au cas où le premier serait faux (rechargement du mod) : au-delà, le tour finit.
  g.relances = e.stop_hook_active === true ? g.relances + 1 : 0
  if (g.relances > MAX_TENTATIVES + g.encore + 1) return undefined
  g.portes++
  await setView(cx, g, { tentative: g.portes })
  const r = await ensureGate(cx)
  if (cx.gate() !== g || !r) return undefined
  if (g.premierRouge === undefined) g.premierRouge = !isGreen(g, r)
  await persistVerif(cx, g)
  return judgeGate(cx, g, r)
}

/** La ligne qui précède le texte de la porte quand le repli relance l'orchestrateur (v3.10). */
export const REPLI_TETE =
  'La porte de fin de revo-flow a été sautée par un autre plugin (son hook Stop n’a pas tourné) : revo-flow l’a jugée à la fin de ton tour et te relance.'

/**
 * Le repli de la porte de fin (v3.10). Un plugin géré (tier managed) peut continuer la chaîne de classic.Stop sous les plugins
 * utilisateur (next.to) : le hook de revo-flow ne tourne pas, la porte ne bloque plus. À la conclusion (turn.complete de l'orchestrateur),
 * si le tour a répondu, que classic.Stop n'a pas tourné depuis son turn.start (stopAttendu) et que la porte s'applique, elle est jugée
 * comme au Stop (stopGate). Rend saute (à compter) et le texte de la relance, ou { saute: false }.
 */
export async function porteRepli(cx: PorteCx, e: { reason: string; stopAttendu: boolean }): Promise<{ saute: boolean; block?: string }> {
  const g = cx.gate()
  if (e.reason !== 'answer' || !e.stopAttendu || !gateApplies(g, await cx.flow(), {})) return { saute: false }
  // Deux relances de suite par le repli : la seconde compte comme une fin de tour qui suit un block (garde-fou de stopGate).
  const block = await stopGate(cx, { stop_hook_active: g.repli === true })
  g.repli = block !== undefined
  return block ? { saute: true, block: `${REPLI_TETE}\n\n${block}` } : { saute: true }
}

/**
 * Le verdict de la porte de fin, dans l'ordre : la porte (rouge : block avec le rapport, 3 fois au plus, puis la question de fin ;
 * en panne : la question à l'utilisateur), puis les critères ko, puis la revue d'architecture. Rend le texte du block, ou rien.
 */
async function judgeGate(cx: PorteCx, g: Gate, r: VerifResultat): Promise<string | undefined> {
  if (isGreen(g, r)) return (await criteresGate(cx, g)) ?? archiGate(cx, g)
  // Des commandes qui n'ont pas pu tourner, sans erreur nouvelle ni garde-fou : rien que l'orchestrateur puisse corriger.
  if (r.etat === 'erreur' && !blockers(g).length) return panneGate(cx, g, r)
  if (g.blocks >= MAX_TENTATIVES + g.encore) {
    if ((await endQuestion(cx, g, r)) === 'terminer') return undefined
    g.encore++
  }
  g.blocks++
  await persistVerif(cx, g)
  return blockText(g, r)
}

/**
 * La porte en panne (v3.6) : une commande en délai dépassé ou plantée, aucune erreur nouvelle. L'utilisateur décide : Relancer la
 * porte (MAX_RELANCES_PANNE fois au plus : le runner a déjà relancé au délai maximal), Terminer non vérifié, ou Voir le détail (la
 * sortie s'ouvre, la question revient, 3 fois au plus). Sans personne, dialogue fermé ou réponse libre : terminer non vérifié,
 * « accepté » seulement sur une réponse de l'utilisateur. Rend le texte du block (après une relance), ou rien.
 */
async function panneGate(cx: PorteCx, g: Gate, r: VerifResultat): Promise<string | undefined> {
  const pannes = pannesOf(r)
  for (let i = 0; i < 3; i++) {
    const relancer = (g.relancesPanne ?? 0) < MAX_RELANCES_PANNE
    const options = relancer ? PANNE : PANNE.slice(1)
    const { answer, how } = await askGate(cx, g, panneQuestion(pannes, relancer), options, { headless: FIN[0]!, dismissed: FIN[0]! }, 'Porte en panne')
    if (answer === 'Voir le détail') await cx.openVerif()
    else return answer === PANNE[0] && relancer ? relancePanne(cx, g) : finPanne(cx, g, how)
  }
  return finPanne(cx, g, 'ferme')
}

/** Relancer la porte en panne, à la demande de l'utilisateur : une porte neuve sur le même état, puis son verdict (judgeGate). */
async function relancePanne(cx: PorteCx, g: Gate): Promise<string | undefined> {
  g.relancesPanne = (g.relancesPanne ?? 0) + 1
  const r = await ensureGate(cx, true)
  if (cx.gate() !== g || !r) return undefined
  return judgeGate(cx, g, r)
}

/** Terminer non vérifié après une panne : la porte est levée ; « accepté » seulement sur une réponse de l'utilisateur. */
async function finPanne(cx: PorteCx, g: Gate, how: 'utilisateur' | 'headless' | 'ferme'): Promise<undefined> {
  g.libre = true
  g.accepte = g.accepte || how === 'utilisateur'
  await persistVerif(cx, g)
  return undefined
}

/** L'état de la porte pour le journal : désactivée, en erreur, observée, vérifiée (verte) ou non vérifiée. */
function etatJournal(g: Gate, green: boolean): VerifJournal['etat'] {
  return g.mode === 'off' ? 'off' : g.erreur ? 'erreur' : g.mode === 'observer' ? 'observe' : green ? 'verifie' : 'non-verifie'
}

/** La revue d'architecture pour le journal : passée sur décision, ou le verdict ARCHI ; rien sans revue. */
function archiJournal(g: Gate): Pick<VerifJournal, 'archi'> {
  const archi: VerifJournal['archi'] = g.archiPassee ? 'passee' : g.archi?.verdict
  return archi ? { archi } : {}
}

/** Les portes jugées, et si la première était rouge. */
function tentativesJournal(g: Gate, r: VerifResultat | undefined, green: boolean): Pick<VerifJournal, 'tentatives' | 'premierRouge'> {
  return { tentatives: Math.max(g.portes, r ? 1 : 0), premierRouge: g.premierRouge ?? (r ? !green : false) }
}

/** Les erreurs de la dernière porte : nouvelles (ou « nouvelle ? ») et préexistantes. */
function erreursJournal(r: VerifResultat | undefined): Pick<VerifJournal, 'nouvelles' | 'preexistantes'> {
  const erreurs = r?.erreurs ?? []
  return { nouvelles: erreurs.filter(x => x.statut === 'nouvelle' || x.statut === 'nouvelle?').length, preexistantes: erreurs.filter(x => x.statut === 'preexistante').length }
}

/** Fini rouge sur décision, et les critères du plan. */
function decisionsJournal(g: Gate, green: boolean): Pick<VerifJournal, 'accepte' | 'criteres'> {
  return { ...(g.accepte && !green ? { accepte: true } : {}), ...(g.criteres.length ? { criteres: criteresCount(g) } : {}) }
}

/** Les commandes en panne de la dernière porte, s'il y en a. */
function pannesJournal(r: VerifResultat | undefined): Pick<VerifJournal, 'pannes'> {
  const pannes = r ? pannesOf(r) : []
  return pannes.length ? { pannes } : {}
}

/** Ce qu'une porte verte n'a pas vu (v3.14) : seulement sur une porte vérifiée, la seule que le verdict dirait « vérifié ✓ ». */
function vueJournal(g: Gate, etat: VerifJournal['etat']): Pick<VerifJournal, 'vue'> {
  return etat === 'verifie' && g.vue ? { vue: g.vue } : {}
}

/** Le champ verif du journal (graphe et store) pour la porte de ce flow. */
export function verifJournal(g: Gate): VerifJournal {
  const r = g.dernier
  const green = r ? isGreen(g, r) : false
  const etat = etatJournal(g, green)
  return {
    ...archiJournal(g),
    etat,
    ...vueJournal(g, etat),
    ...tentativesJournal(g, r, green),
    ...erreursJournal(r),
    dureeMs: g.dureeMs,
    triches: g.triches.length,
    ...decisionsJournal(g, green),
    ...pannesJournal(r),
    ...crapJournal(r),
    ...webJournal(g),
    ...mobileJournal(g),
  }
}

/** La preuve mobile du flow, pour le journal : son état, ses captures, et les verdicts appuyés sur l'appareil (dont ko). */
function mobileJournal(g: Gate): Pick<VerifJournal, 'mobile'> {
  const m = g.mobile
  if (!m || m.etat === 'non-demande') return {}
  const mobile = (g.verdicts ?? []).filter(v => v.mobile)
  return { mobile: { etat: m.etat, captures: m.captures.length, verdicts: mobile.length, ko: mobile.filter(v => v.verdict === 'ko').length } }
}

/** La preuve web du flow, pour le journal : son état, ses captures, et les verdicts appuyés sur le navigateur (dont ko). */
function webJournal(g: Gate): Pick<VerifJournal, 'web'> {
  const w = g.web
  if (!w || w.etat === 'non-demande') return {}
  const web = (g.verdicts ?? []).filter(v => v.web)
  return { web: { etat: w.etat, captures: w.captures.length, verdicts: web.length, ko: web.filter(v => v.verdict === 'ko').length } }
}

/** Le score CRAP de la dernière porte, pour le journal : fonctions au-dessus du seuil, touchées par le flow ou non ; rien si la commande n'a pas jugé. */
function crapJournal(r: VerifResultat | undefined): Pick<VerifJournal, 'crap'> {
  const c = r?.commandes.find(x => x.outil === 'qualite' && (x.etat === 'ok' || x.etat === 'ko'))
  return c ? { crap: { fonctions: c.nouvelles + c.preexistantes, nouvelles: c.nouvelles, preexistantes: c.preexistantes } } : {}
}

/** Les critères du flow pour le verdict et le journal : leur nombre, ceux jugés ok, et ceux jugés ko (absent sans ko). */
function criteresCount(g: Gate): { total: number; ok: number; ko?: number } {
  const ko = g.verdicts?.filter(v => v.verdict === 'ko').length ?? 0
  return { total: g.criteres.length, ok: g.verdicts?.filter(v => v.verdict === 'ok').length ?? 0, ...(ko ? { ko } : {}) }
}

/**
 * Le segment de la notification de fin : « vérifié ✓ », « non vérifié (typecheck ✗) », « non vérifié (porte en panne : flutter-test
 * délai dépassé) », « non vérifié (erreur de revo-flow) » ; puis les critères s'il y en a : « vérifié ✓ · critères 6/8 · 1 ko ».
 */
export function verifSegment(g: Gate): string {
  if (g.mode === 'off') return ''
  if (g.erreur) return 'non vérifié (erreur de revo-flow)'
  const r = g.dernier
  if (!r) return ''
  const crit = criteresMark(criteresCount(g))
  return crit ? `${gateLine(g, r)} · ${crit}` : gateLine(g, r)
}

/** Le verdict d'une porte verte qui n'a rien vu (v3.14) : jamais « vérifié ✓ ». */
const VUE_LIGNE: Record<VerifVue, string> = { aveugle: 'non vérifié : porte aveugle', rien: 'rien à vérifier' }

/** La porte verte sans garde-fou ni triche : « vérifié ✓ », sauf si elle n'a rien vu. */
function verteLigne(g: Gate, r: VerifResultat): string {
  return g.vue ? VUE_LIGNE[g.vue] : summaryLine(r)
}

/** Ce qui garde une porte verte rouge : une triche (v3.14), ou un garde-fou refusé (test gelé, configuration des vérifications). */
function blocageTexte(g: Gate): string {
  return trichesOuvertes(g).some(t => !t.bloquant) ? 'triche détectée' : 'garde-fou refusé'
}

/** Le verdict de la porte sans préfixe : vérifié, aveugle, rien à vérifier, rouge, en panne, triche ou garde-fou refusé. */
function porteLigne(g: Gate, r: VerifResultat): string {
  const bloque = blockers(g).length > 0
  if (r.etat === 'vert') return bloque ? `non vérifié (${blocageTexte(g)})` : verteLigne(g, r)
  return r.etat === 'erreur' && !bloque ? `non vérifié (${panneText(r)})` : summaryLine(r)
}

/** Le verdict de la porte seule, préfixé en observateur, « accepté » quand l'utilisateur l'a voulu. */
function gateLine(g: Gate, r: VerifResultat): string {
  const prefix = g.mode === 'observer' ? 'vérif observée : ' : ''
  return `${prefix}${porteLigne(g, r)}${g.accepte && !isGreen(g, r) ? ' · accepté' : ''}`
}

/** Le testeur a fini : ses fichiers de test (ceux qu'il a modifiés) sont gelés à leur hash git (§8). */
export async function freezeTester(cx: PorteCx, a: FlowAgent) {
  const g = cx.gate()
  if (!g) return
  const mine = [
    ...new Set(
      (await cx.entrees())
        .filter(x => x.by === a.key)
        .map(x => relTo(g.ref.racine, x.path))
        .filter((p): p is string => !!p && isTestFile(p, g.ref.racine)),
    ),
  ]
  if (!mine.length) return
  const hashes = await hashFiles(cx, g.ref.racine, mine)
  const files = mine.filter(p => hashes[p]).map(p => ({ p, h: hashes[p]! }))
  if (!files.length) return
  g.gel = freeze(files, a.key, g.gel)
  await persistVerif(cx, g)
  await setView(cx, g, { geles: g.gel.map(x => ({ p: x.p })) })
  cx.toast(`revo-flow : ${plural(files.length, 'test')} de « ${a.name} » ${files.length > 1 ? 'gelés' : 'gelé'}`)
}

/**
 * Le refus d'une édition (Edit, Write, NotebookEdit) au titre du gel : le testeur ne touche qu'aux fichiers de test, un test gelé
 * ne se modifie que par son auteur jusqu'au dégel. Rien hors d'un flow vérifié.
 */
export async function editDenial(cx: PorteCx, e: { agentId?: string }): Promise<string | undefined> {
  const g = cx.gate()
  if (!g) return undefined
  const flow = await cx.flow()
  if (!flow || flow.id !== g.flowId || flow.phase === 'done') return undefined
  const input = e as unknown as Record<string, unknown>
  const raw = text(input.file_path) || text(input.notebook_path)
  if (!raw) return undefined
  const who = cx.whoIs(flow, e.agentId) ?? e.agentId ?? ''
  const a = who && who !== 'lead' ? flow.agents.find(x => x.key === who) : undefined
  if (a && isTester(a)) {
    const deny = testerDenial(raw, g.ref.racine)
    if (deny) return deny
  }
  return g.gel.length ? frozenDenial(g.gel, relTo(g.ref.racine, raw) ?? raw, who) : undefined
}

/** La consigne de tâche du vérificateur : critères, git diff --stat du flow, commandes confirmées, triches repérées, preuve web. */
export async function verifierBrief(cx: PorteCx): Promise<string | undefined> {
  const g = cx.gate()
  if (!g) return undefined
  // Le diff du brief vient du worktree voisin où le flow a écrit (v3.15), comme celui de la porte.
  await adopteWorktree(cx, g)
  const stat = await diffStat(cx, g)
  const preuve = await preuveTask(cx, g.ref, await graphePreuve(cx, g))
  return verifierTask(g.criteres, stat, withoutCrap(verifOf(cx, g)?.commandes ?? []), g.triches, preuve, await archiDuBrief(cx, g), g.worktree)
}

/** Le diff --stat du flow depuis le commit de départ, là où la porte travaille. */
const diffStat = async (cx: PorteCx, g: Gate) => (g.commit ? await cx.git(racineDe(g), ['diff', '--stat', g.commit, '--']) : '')

/** Le graphe pour la preuve à l'exécution ; inutile si web et mobile sont coupés. */
const graphePreuve = async (cx: PorteCx, g: Gate) => (cx.opts.web === 'off' && cx.opts.mobile === 'off' ? null : await cx.graphOf(g.ref).catch(cx.avale('cache.graphe', null)))

/** La revue d'architecture du brief ; en mode léger, elle n'est pas exigée : rien. */
const archiDuBrief = async (cx: PorteCx, g: Gate) => (cx.opts.architecture && !g.leger ? await archiBrief(cx, g).catch(cx.avale('porte.archi')) : undefined)

/**
 * La base de la revue d'architecture : le point où la branche quitte la branche par défaut (origin/HEAD, sinon main, master, develop),
 * pour juger tout le code de la branche ou de la PR ; sur la branche par défaut elle-même, le commit de départ du flow.
 */
async function archiBase(cx: PorteCx, g: Gate): Promise<{ base: string; label: string }> {
  const racine = racineDe(g)
  const head = (await cx.git(racine, ['rev-parse', 'HEAD'])).trim()
  const defaut = (await cx.git(racine, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim()
  for (const ref of [...(defaut ? [defaut] : []), 'origin/main', 'origin/master', 'main', 'master', 'origin/develop', 'develop']) {
    const mb = (await cx.git(racine, ['merge-base', 'HEAD', ref])).trim()
    if (mb && mb !== head) return { base: mb, label: `point de départ de la branche depuis ${ref}` }
    if (mb) break
  }
  return { base: g.commit || head, label: 'commit de départ du flow' }
}

/** Le paragraphe « Architecture » du vérificateur : base, fichiers de la branche, documents du projet, indices calculés. */
async function archiBrief(cx: PorteCx, g: Gate): Promise<string> {
  const racine = racineDe(g)
  const { base, label } = await archiBase(cx, g)
  const suivis = parseNameStatus(await cx.git(racine, ['diff', '--name-status', '-M', base, '--']))
  const nonSuivis = (await cx.git(racine, ['ls-files', '--others', '--exclude-standard'])).split(/\r?\n/).filter(Boolean)
  const fichiers = [...suivis, ...nonSuivis.filter(p => !suivis.some(f => f.p === p)).map(p => ({ statut: 'A' as const, p }))]
  const ajoutes = fichiers.filter(f => f.statut === 'A' || f.statut === 'R').map(f => f.p)
  const existants = (await cx.git(racine, ['ls-tree', '-r', '--name-only', base])).split(/\r?\n/).filter(Boolean)
  // Les noms définis par les lignes ajoutées (fichiers suivis : le diff ; non suivis : tout le fichier), puis leurs définitions ailleurs.
  const diff = await cx.git(racine, ['diff', '--unified=0', base, '--', ...fichiers.filter(f => f.statut !== 'D').map(f => f.p).slice(0, 80)])
  const ajouts: Record<string, string[]> = Object.fromEntries(fichiersDuDiff(diff).map(f => [f.p, f.ajouts]))
  for (const p of nonSuivis.slice(0, 30)) {
    const t = await cx.fs.read(`${normalizePath(racine)}/${p}`).catch(() => undefined)
    if (typeof t === 'string' && t.length < 200_000) ajouts[p] = t.split(/\r?\n/)
  }
  const ouDefini: Record<string, string> = {}
  for (const [p, lignes] of Object.entries(ajouts)) for (const n of definedNames(lignes)) ouDefini[n] ??= p
  const noms = Object.keys(ouDefini).slice(0, 20)
  const motif = definitionPattern(noms)
  const grep = motif ? await cx.git(racine, ['grep', '-n', '-I', '-E', motif]) : ''
  const docs: string[] = []
  for (const d of ARCHI_DOCS) if (await cx.fs.exists(`${normalizePath(racine)}/${d}`).catch(() => false)) docs.push(d)
  const indices = [...placementHints(ajoutes, existants), ...homonymHints(ajoutes, existants), ...duplicateHints(grep, noms, ouDefini)]
  return archiTask({ base, baseLabel: label, fichiers, docs, indices })
}

/**
 * Le paragraphe de la preuve à l'exécution du vérificateur, choisi selon le projet : « Preuve mobile » sur une app Flutter, React Native
 * ou Expo (même désactivée, pour le dire), sinon « Preuve web » (serveur de dev de package.json).
 */
async function preuveTask(cx: PorteCx, ref: ProjectRef, graph: Graph | null | undefined): Promise<string> {
  const mobile = await mobileDispo(cx, ref, graph)
  if (mobile.app) return verifierMobileTask(mobile)
  return verifierWebTask(await webDispo(cx, ref, graph))
}

/** La revue d'architecture est-elle exigée ? Option active, vérificateur enregistré, et flow hors mode léger. */
const archiExigee = (cx: PorteCx, g: Gate) => cx.opts.architecture && cx.hasVerifier() && !g.leger

/** La réponse du vérificateur : un verdict par critère (parseVerdicts), dans le panneau ; une réponse sans aucun verdict lisible ne remplace pas la précédente. */
export async function readVerdicts(cx: PorteCx, answer: string) {
  const g = cx.gate()
  if (!g) return
  const avecArchi = archiExigee(cx, g)
  if (!g.criteres.length && !avecArchi) return
  const tous = parseVerdicts(answer, avecArchi ? [...g.criteres, ARCHI_CRITERE] : g.criteres)
  const lisible = (v: CritereVerdict) => !/^pas de verdict|^réponse du vérificateur illisible/.test(v.preuve)
  const verdicts = tous.filter(v => v.id !== ARCHI_ID)
  const archi = tous.find(v => v.id === ARCHI_ID)
  if (g.criteres.length && (verdicts.some(lisible) || !g.verdicts)) {
    g.verdicts = verdicts
    g.verdictsSeq = g.seq
    await persistVerif(cx, g)
    await setView(cx, g, { criteres: { total: g.criteres.length, ok: verdicts.filter(v => v.verdict === 'ok').length, verdicts } })
  }
  // La revue d'architecture : un verdict lisible remplace le précédent ; une réponse sans ARCHI ne compte pas comme une revue.
  if (archi && lisible(archi)) {
    g.archi = { verdict: archi.verdict, preuve: archi.preuve, seq: g.seq }
    await setView(cx, g, { archi: { verdict: archi.verdict, preuve: archi.preuve } })
  }
}

/** Un vérificateur lancé n'a-t-il pas encore répondu (selon Claude Code) ? Le flow ne se clôt pas avant sa réponse. */
export async function verifierRunning(cx: PorteCx): Promise<boolean> {
  if (!cx.pendingVerifiers.size) return false
  const list = await cx.agents().catch(cx.avale('agents.liste', []))
  for (const id of [...cx.pendingVerifiers]) {
    const info = list.find(x => x.id === id)
    if (!info || cx.agentFini(info.status)) cx.pendingVerifiers.delete(id)
  }
  return cx.pendingVerifiers.size > 0
}

/** Les critères jugés ko par le vérificateur, avec leur texte : ce que la porte renvoie à l'orchestrateur. */
const koCriteres = (g: Gate) =>
  (g.verdicts ?? []).filter(v => v.verdict === 'ko').map(v => ({ id: v.id, preuve: v.preuve, texte: g.criteres.find(c => c.id === v.id)?.texte ?? '' }))

/**
 * Les critères ko à la porte de fin (v3.6), une fois la porte verte et avant la revue d'architecture, sur le modèle d'archiGate : la
 * conclusion est refusée, l'orchestrateur reçoit chaque critère ko et sa preuve ; un ko rendu avant une modification du code demande
 * un nouveau verdict. Plafond comme la porte, puis la question (Terminer malgré / Une tentative de plus). Un critère non vérifiable ou
 * sans verdict ne bloque pas. Rend le texte du block, ou rien.
 */
async function criteresGate(cx: PorteCx, g: Gate): Promise<string | undefined> {
  const kos = koCriteres(g)
  if (!kos.length || g.criteresPasses || (await verifierRunning(cx))) return undefined
  g.criteresBlocks = (g.criteresBlocks ?? 0) + 1
  await persistVerif(cx, g)
  if (g.criteresBlocks > MAX_TENTATIVES + g.encore && (await criteresQuestion(cx, g, kos)) === 'terminer') return undefined
  return criteresKoText(kos, g.criteres.length, g.verdictsSeq !== undefined && g.verdictsSeq !== g.seq, { verificateur: VERIFIER_TYPE, verif: VERIF_TOOL })
}

/**
 * La question des critères ko (plafond atteint, ou exception demandée avec `motif`) : Terminer malgré (les critères sont passés, accepté
 * si l'utilisateur l'a dit) ou Une tentative de plus. Sans personne : terminer au plafond, une tentative de plus sur une exception (comme
 * la revue d'architecture) ; dialogue fermé : une tentative de plus.
 */
async function criteresQuestion(cx: PorteCx, g: Gate, kos: ReturnType<typeof koCriteres>, motif?: string): Promise<'terminer' | 'encore'> {
  const q = `${plural(kos.length, 'critère')} ko : ${kos.map(k => `${k.id} (${k.preuve.slice(0, 120)})`).join(' ; ')}.${motif ? ` L’orchestrateur demande une exception : « ${motif} ».` : ''} Terminer quand même ?`
  const { answer, how } = await askGate(cx, g, q, CRITERES_KO, { headless: motif ? CRITERES_KO[1]! : CRITERES_KO[0]!, dismissed: CRITERES_KO[1]! }, 'Critères ko')
  if (answer !== CRITERES_KO[0]) {
    // Seule la question du plafond accorde une tentative de plus : une exception demandée (motif) ne repousse jamais le plafond, sinon,
    // sans personne à qui demander, un orchestrateur qui la redemande à chaque block ne serait jamais libéré.
    if (!motif) g.encore++
    await persistVerif(cx, g)
    return 'encore'
  }
  g.criteresPasses = true
  g.accepte = g.accepte || how === 'utilisateur'
  await persistVerif(cx, g)
  return 'terminer'
}

/**
 * La revue d'architecture à la porte de fin (v3.2), une fois la porte verte : obligatoire à chaque flow vérifié. Sans verdict ARCHI, le
 * block demande de lancer le vérificateur ; « ko », de corriger puis de relancer une revue (ou de demander une exception). Plafond comme
 * la porte, puis la question. Rend le texte du block, ou rien.
 */
async function archiGate(cx: PorteCx, g: Gate): Promise<string | undefined> {
  if (!archiExigee(cx, g) || g.archiPassee) return undefined
  // Un vérificateur au travail : sa réponse arrive, le tour peut finir (le flow ne se clôt pas avant elle).
  if (await verifierRunning(cx)) return undefined
  const a = g.archi
  if (a && a.verdict !== 'ko') return undefined
  const aRevoir = a?.verdict === 'ko' && a.seq !== g.seq
  g.archiBlocks = (g.archiBlocks ?? 0) + 1
  if (g.archiBlocks > MAX_TENTATIVES + g.encore) {
    const { answer, how } = await askGate(
      cx,
      g,
      `La revue d’architecture n’est pas passée${a?.verdict === 'ko' ? ` : ${a.preuve}` : ' : le vérificateur n’a pas été lancé'}. Terminer quand même ?`,
      ['Terminer sans', 'Une tentative de plus'],
      { headless: 'Terminer sans', dismissed: 'Une tentative de plus' },
      'Revue d’architecture',
    )
    if (answer === 'Terminer sans') {
      g.archiPassee = true
      g.accepte = g.accepte || how === 'utilisateur'
      await setView(cx, g, { archi: { verdict: 'passee', ...(a ? { preuve: a.preuve } : {}) } })
      return undefined
    }
    g.encore++
  }
  if (!a || aRevoir) {
    await setView(cx, g, { archi: { verdict: 'attente', ...(aRevoir ? { preuve: a!.preuve } : {}) } })
    return [
      aRevoir ? 'Revue d’architecture (revo-flow) : le code a changé depuis le « ko » ; une nouvelle revue est obligatoire.' : 'Revue d’architecture obligatoire (revo-flow) : la porte est verte, il reste l’étape ARCHI.',
      `Lance le vérificateur avec l’outil Agent (subagent_type « ${VERIFIER_TYPE} », description « Vérificateur »)${g.criteres.length ? ' : il juge les critères et l’architecture' : ' : il juge l’architecture du code de la branche'} (fichiers au bon endroit, conventions du projet, rien de redéfini qui existe déjà). Attends sa réponse, puis conclus.`,
    ].join('\n')
  }
  return [
    `Revue d’architecture : ko. ${a.preuve}`,
    `Corrige (toi-même, ou en reprenant l’agent concerné avec SendMessage), puis relance le vérificateur pour une nouvelle revue ; ou demande une exception (${VERIF_TOOL} action exception, avec motif) si ce n’est pas à corriger dans ce flow.`,
  ].join('\n')
}

/**
 * Après un rechargement du mod en plein flow : la porte est reconstruite depuis l'atom verifFlow (gel, critères, tentatives)
 * et le graphe (commandes) ; la base qui tournait est perdue, ses erreurs seront « nouvelle ? ».
 */
export async function restoreVerif(cx: PorteCx) {
  const flow = await cx.flow()
  const saved = await cx.lirePersiste()
  if (cx.gate() || !flow || flow.phase === 'done' || !saved || saved.flowId !== flow.id) return
  const ref = await cx.resolveProject().catch(cx.avale('porte.projet'))
  if (!ref) return
  cx.setFlowRef(cx.flowRef() ?? ref)
  await cx.graphOf(ref).catch(cx.avale('cache.graphe', null))
  const g: Gate = {
    flowId: saved.flowId,
    mode: saved.mode,
    ref,
    commit: saved.commit,
    saleAuDepart: new Set(),
    departComplet: new Set(),
    departInconnu: true,
    seq: 0,
    blocks: saved.blocks,
    encore: 0,
    relances: 0,
    portes: saved.portes,
    dureeMs: 0,
    gel: saved.gel,
    gelesModifies: [],
    triches: [],
    decisions: new Map(),
    criteres: saved.criteres,
    ...(saved.accepte ? { accepte: true, libre: true } : {}),
    // Les verdicts reviennent avec la porte : un critère ko bloque encore (verdictsSeq = seq : pas de « code changé depuis » inventé).
    ...(saved.verdicts ? { verdicts: saved.verdicts, verdictsSeq: 0 } : {}),
    ...(saved.criteresBlocks ? { criteresBlocks: saved.criteresBlocks } : {}),
    ...(saved.criteresPasses ? { criteresPasses: true } : {}),
    ...(saved.relancesPanne ? { relancesPanne: saved.relancesPanne } : {}),
    // Le mode léger vit dans le flow : la porte reconstruite le reprend.
    ...(flow.leger ? { leger: true } : {}),
  }
  cx.setGate(g)
  // La preuve web : un serveur en question, en démarrage ou prêt est mort avec le module (arrete) ; les captures restent.
  const view = await cx.lireVue()
  const live = (s: WebEtat) => s === 'question' || s === 'demarrage' || s === 'pret'
  const web = view?.web ? { ...view.web, etat: live(view.web.etat) ? ('arrete' as const) : view.web.etat } : undefined
  if (web) {
    g.web = {
      etat: web.etat,
      captures: [...web.captures],
      sortie: '',
      ...(web.url ? { url: web.url } : {}),
      ...(web.existant ? { existant: true } : {}),
      ...(web.note ? { note: web.note } : {}),
      ...(web.commande ? { commande: web.commande } : {}),
    }
  }
  // La preuve mobile : une app en question, en démarrage, en installation ou prête est morte avec le module (arrete) ; les captures restent.
  const liveM = (s: MobileEtat) => s === 'question' || s === 'demarrage' || s === 'installation' || s === 'pret'
  const mobile = view?.mobile ? { ...view.mobile, etat: liveM(view.mobile.etat) ? ('arrete' as const) : view.mobile.etat } : undefined
  if (mobile) {
    g.mobile = {
      etat: mobile.etat,
      captures: [...mobile.captures],
      sortie: '',
      ...(mobile.note ? { note: mobile.note } : {}),
      ...(mobile.commande ? { commande: mobile.commande } : {}),
    }
  }
  await cx.vue(v =>
    v
      ? {
          ...v,
          base: v.base === 'en_cours' ? 'absente' : v.base,
          etat: v.etat === 'en_cours' || v.etat === 'base' ? 'attente' : v.etat,
          ...(web ? { web } : {}),
          ...(mobile ? { mobile } : {}),
        }
      : v,
  )
}

/** La réponse à un sous-agent qui demande `verif lancer` : il n'y a qu'une vérification, la porte de fin. */
const AGENT_LANCER =
  'revo-flow verif : pas de vérification par agent. La porte lance le lint, le typage et les tests une seule fois, quand tous les agents ont fini ; si elle trouve une erreur dans tes fichiers, l’orchestrateur te renverra la corriger. Termine tes tâches.'

/** `verif lancer` de l'orchestrateur : tout le flow, ou les fichiers donnés. */
async function lancerTool(cx: PorteCx, g: Gate, who: string, e: Record<string, unknown>): Promise<string> {
  // Une seule vérification par flow (v3.1.2) : la porte, quand tous les agents ont fini. Un agent qui vérifiait ses fichiers relançait
  // le typage du projet entier et attendait les autres dans la file : c'est ce qui ralentissait chaque agent.
  if (who !== 'lead') return AGENT_LANCER
  if (g.mode === 'off') return 'revo-flow verif : pas de vérification pour ce flow (option ou choix de l’utilisateur) ; continue.'
  if (g.proposees) return 'revo-flow verif : les commandes de vérification attendent encore la confirmation de l’utilisateur ; continue, la porte de fin vérifiera.'
  const given = (Array.isArray(e.fichiers) ? e.fichiers : []).map(text).filter(Boolean).map(p => relTo(g.ref.racine, p) ?? p)
  const flow = await cx.flow()
  const mine =
    who === 'lead'
      ? await flowScope(cx, g)
      : (await cx.entrees())
          .filter(x => x.by === who)
          .map(x => relTo(g.ref.racine, x.path))
          .filter((p): p is string => !!p)
  const files = await existing(cx, g, [...new Set([...mine, ...given])])
  if (!files.length) return 'revo-flow verif : aucun fichier modifié à ton nom, rien à vérifier (donne-les dans « fichiers » si tu les as créés par Bash).'
  await g.base?.catch(() => undefined)
  const pv = verifOf(cx, g)
  if (!pv?.commandes.length) return 'revo-flow verif : aucune commande de vérification confirmée pour ce projet ; continue.'
  const graph = cx.graphe(g.ref.cle)
  const testsOf = testsOfGraph(graph)
  const only = who === 'lead' ? undefined : files
  const annotes = await annotesOf(cx, g, files)
  const r = await cx.serial(async () => {
    await setView(cx, g, { etat: 'en_cours', commandes: [] })
    try {
      return await runGate(await ioPorte(cx, g), pv, {
        changed: files,
        files: Object.keys(graph?.fichiers ?? {}),
        ...(testsOf ? { testsOf } : {}),
        ...(annotes.length ? { annotes } : {}),
        commit: g.commit,
        ...(only ? { seulement: only } : {}),
        onProgress: c => void onCommand(cx, g, c).catch(cx.avale('porte.statut')),
      })
    } finally {
      cx.effaceStatut()
    }
  })
  await keepLearned(cx, g, r.verif)
  // Le panneau montre l'exécution ; la porte de fin reste celle de tout le flow.
  await setView(cx, g, { etat: g.dernier ? (isGreen(g, g.dernier) ? 'vert' : 'rouge') : 'attente', commandes: r.resultat.commandes })
  const name = flow?.agents.find(a => a.key === who)?.name
  return `${name ? `revo-flow verif (« ${name} », ${plural(files.length, 'fichier')}) :\n` : ''}${reportText(r.resultat, { ...(only ? { seulement: only } : {}) })}`
}

/** Une commande proposée par l'orchestrateur : validée champ par champ, source « orchestrateur » si elle est nouvelle. */
function commandOf(raw: unknown, known: VerifCommande[]): VerifCommande | string {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const id = text(o.id)
  const outils: VerifOutil[] = ['lint', 'typage', 'tests', 'format', 'generation', 'qualite']
  const portees: VerifPortee[] = ['fichiers', 'lies', 'projet']
  const formats: VerifFormat[] = ['eslint-json', 'tsc', 'vitest-json', 'jest-json', 'biome', 'dart-machine', 'flutter-json', 'texte', 'bun-test', 'deno', 'crap']
  const argv = Array.isArray(o.argv) ? o.argv.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
  if (!id) return 'une commande sans « id »'
  if (!outils.includes(text(o.outil) as VerifOutil)) return `« ${id} » : outil doit être lint, typage, tests, format, generation ou qualite`
  const format = formats.includes(text(o.format) as VerifFormat) ? (text(o.format) as VerifFormat) : 'texte'
  // Le score CRAP ne lance rien (il lit la couverture des tests liés) : outil qualite et format crap vont ensemble, argv vide permis.
  const crap = format === 'crap'
  if (crap !== (text(o.outil) === 'qualite')) return `« ${id} » : le score CRAP s'écrit outil qualite et format crap, les deux ensemble`
  if (!argv.length && !crap) return `« ${id} » : argv vide (la commande mot à mot, sans shell)`
  if (!portees.includes(text(o.portee) as VerifPortee)) return `« ${id} » : portee doit être fichiers, lies ou projet`
  const seuil = typeof o.seuil === 'number' && Number.isFinite(o.seuil) && o.seuil > 0 ? o.seuil : undefined
  const same = known.find(k => k.id === id)
  const unchanged = same && same.argv.join('\u0000') === argv.join('\u0000') && same.portee === text(o.portee)
  return {
    id,
    outil: text(o.outil) as VerifOutil,
    argv,
    portee: text(o.portee) as VerifPortee,
    format,
    source: same && unchanged ? same.source : 'orchestrateur',
    ...(text(o.declencheur) ? { declencheur: text(o.declencheur) } : {}),
    ...learnedOf(same),
    ...(texts(o.exclus).length ? { exclus: texts(o.exclus) } : same?.exclus?.length ? { exclus: same.exclus } : {}),
    ...(same?.origine ? { origine: same.origine } : {}),
    ...(crap ? { seuil: seuil ?? same?.seuil ?? CRAP_SEUIL } : {}),
  }
}

/** `verif commandes` (orchestrateur) : une liste corrigée, ou des tests à exclure d'une commande ; toujours reposée à l'utilisateur. */
async function commandesTool(cx: PorteCx, g: Gate, e: Record<string, unknown>): Promise<string> {
  const pv = verifOf(cx, g)
  const known = g.proposees?.commandes ?? pv?.commandes ?? []
  let list: VerifCommande[]
  if (Array.isArray(e.commandes) && e.commandes.length) {
    const parsed = e.commandes.map(c => commandOf(c, known))
    const bad = parsed.find((c): c is string => typeof c === 'string')
    if (bad) return `revo-flow verif : commandes refusées : ${bad}.`
    list = parsed as VerifCommande[]
  } else if (texts(e.exclus).length) {
    const id = text(e.commande)
    const target = known.find(c => c.id === id)
    if (!target) return `revo-flow verif : « commande » = l’id d’une commande connue (${known.map(c => c.id).join(', ') || 'aucune'}).`
    list = known.map(c => (c.id === id ? { ...c, exclus: [...new Set([...(c.exclus ?? []), ...texts(e.exclus)])] } : c))
  } else return 'revo-flow verif : donne « commandes » (la liste corrigée) ou « commande » et « exclus » (les motifs de tests à exclure).'
  const pieges = g.proposees?.pieges ?? pv?.pieges ?? []
  const hashes = g.proposees?.hashes ?? pv?.manifestes ?? {}
  const wasOff = g.mode === 'off'
  if (wasOff) g.mode = cx.opts.verif
  const note = await confirmCommands(cx, g, list, pieges, hashes)
  if (cx.gate() !== g) return 'revo-flow verif : le flow a changé entre-temps.'
  if (note) return `revo-flow verif : l’utilisateur veut encore ajuster ; demande-lui quoi, puis rappelle l’action commandes.\n${note}`
  if (g.mode === 'off') return 'revo-flow verif : l’utilisateur ne veut pas de vérification pour ce flow.'
  return `revo-flow verif : ${plural(list.length, 'commande')} confirmée${list.length > 1 ? 's' : ''} par l’utilisateur et enregistrée${list.length > 1 ? 's' : ''} pour ${g.ref.nom}.`
}

/**
 * `verif exception` (orchestrateur) : terminer malgré ce qui bloque, sur décision de l'utilisateur, dans l'ordre de la porte de fin :
 * la porte rouge (question de fin), puis les critères ko (v3.6), puis la revue d'architecture ko.
 */
async function exceptionTool(cx: PorteCx, g: Gate, motif: string): Promise<string> {
  if (!motif) return 'revo-flow verif : « motif » manquant (pourquoi terminer malgré la porte rouge, en une phrase).'
  const r = g.dernier
  if (r && !isGreen(g, r)) return exceptionPorte(cx, g, r, motif)
  if (r && koCriteres(g).length && !g.criteresPasses) return exceptionCriteres(cx, g, motif)
  if (r && g.archi?.verdict === 'ko' && !g.archiPassee) return exceptionArchi(cx, g, g.archi.preuve, motif)
  return 'revo-flow verif : la porte n’est pas rouge, pas d’exception à demander.'
}

/**
 * L'exception sur une porte rouge : des triches pas encore soumises, sur une porte sans erreur (v3.14) : l'utilisateur les accepte ou les
 * refuse une à une (exceptionTriches) ; sinon la question de fin (Terminer non vérifié, Une tentative de plus, Voir le détail).
 */
async function exceptionPorte(cx: PorteCx, g: Gate, r: VerifResultat, motif: string): Promise<string> {
  if (r.etat === 'vert' && trichesSansReponse(g).length) return exceptionTriches(cx, g, motif)
  const choice = await endQuestion(cx, g, r, motif)
  if (choice === 'terminer') return 'revo-flow verif : l’utilisateur accepte de terminer non vérifié ; conclus (le flow sera marqué non vérifié).'
  if (g.blocks >= MAX_TENTATIVES + g.encore) g.encore++
  await persistVerif(cx, g)
  return 'revo-flow verif : l’utilisateur veut une tentative de plus : corrige, puis conclus.'
}

/**
 * L'exception sur des triches (v3.14) : chacune est soumise à l'utilisateur avec le motif de l'orchestrateur. Acceptées, la porte
 * repasse au vert et la suite (critères, architecture) se juge comme d'habitude ; une refusée garde la porte rouge.
 */
async function exceptionTriches(cx: PorteCx, g: Gate, motif: string): Promise<string> {
  for (const t of trichesSansReponse(g)) await askTriche(cx, g, t, `L’orchestrateur demande une exception pour une triche du diff : ${tricheTexte(t)}. Motif : « ${motif} ». Accepter ce changement ?`)
  await showResult(cx, g)
  if (g.dernier && isGreen(g, g.dernier)) return 'revo-flow verif : l’utilisateur accepte les triches ; la porte est verte, conclus (elles restent dans le rapport).'
  return `revo-flow verif : la porte reste rouge : ${blockers(g).join(' ')} Corrige, puis conclus.`
}

/** L'exception sur des critères ko (v3.6) : Terminer malgré (critères passés) ou Une tentative de plus ; sans personne, une tentative de plus. */
async function exceptionCriteres(cx: PorteCx, g: Gate, motif: string): Promise<string> {
  if ((await criteresQuestion(cx, g, koCriteres(g), motif)) === 'encore') return 'revo-flow verif : l’utilisateur veut que les critères ko soient corrigés : corrige, relance le vérificateur, puis conclus.'
  return 'revo-flow verif : l’utilisateur accepte de terminer malgré les critères ko ; conclus.'
}

/** L'exception sur une revue d'architecture « ko » : Terminer sans (revue passée) ou Une tentative de plus ; sans personne, une tentative de plus. */
async function exceptionArchi(cx: PorteCx, g: Gate, preuve: string, motif: string): Promise<string> {
  const { answer, how } = await askGate(
    cx,
    g,
    `L’orchestrateur demande de terminer malgré la revue d’architecture « ko » (${preuve}) : « ${motif} ». Terminer quand même ?`,
    ['Terminer sans', 'Une tentative de plus'],
    { headless: 'Une tentative de plus', dismissed: 'Une tentative de plus' },
    'Revue d’architecture',
  )
  if (answer !== 'Terminer sans') return 'revo-flow verif : l’utilisateur veut que l’architecture soit corrigée : corrige, relance le vérificateur, puis conclus.'
  g.archiPassee = true
  g.accepte = g.accepte || how === 'utilisateur'
  await setView(cx, g, { archi: { verdict: 'passee', preuve } })
  return 'revo-flow verif : l’utilisateur accepte de terminer malgré la revue d’architecture ; conclus.'
}

/**
 * L'outil verif : lancer, resultat, commandes, exception, degeler, web. commandes, exception et degeler sont réservées à l'orchestrateur,
 * web au vérificateur (et à l'orchestrateur).
 */
export async function verifTool(cx: PorteCx, e: Record<string, unknown> & { agentId?: string }): Promise<string> {
  const action = text(e.action).toLowerCase()
  const g = cx.gate()
  const flow = await cx.flow()
  if (!g || !flow || flow.id !== g.flowId || flow.phase === 'done') return 'revo-flow verif : aucun flow vérifié en cours ; continue.'
  const who = cx.whoIs(flow, e.agentId) ?? e.agentId ?? 'lead'
  const leadOnly = (s: string) => (who === 'lead' ? undefined : `revo-flow verif : l’action ${s} est réservée à l’orchestrateur ; dis-lui ce qu’il faut dans ta réponse.`)
  switch (action) {
    case 'lancer':
      return lancerTool(cx, g, who, e)
    case 'resultat': {
      if (!g.dernier) return g.porte && !g.porte.fini ? 'revo-flow verif : la porte tourne encore ; rappelle resultat dans un moment.' : 'revo-flow verif : aucune porte encore lancée (elle part quand tous les agents ont fini).'
      const extra = blockers(g)
      const crit = g.verdicts?.length ? [`Critères : ${g.verdicts.map(v => `${v.id} ${v.verdict}`).join(', ')}`] : []
      return [reportText(g.dernier, { tentative: g.portes, maxTentatives: MAX_TENTATIVES }), ...extra.map(x => `- ${x}`), ...crit].join('\n')
    }
    case 'commandes':
      return leadOnly('commandes') ?? commandesTool(cx, g, e)
    case 'exception':
      return leadOnly('exception') ?? exceptionTool(cx, g, text(e.motif))
    case 'degeler': {
      const denied = leadOnly('degeler')
      if (denied) return denied
      const motif = text(e.motif)
      const asked = [...texts(e.fichiers), text(e.chemin)].filter(Boolean).map(p => relTo(g.ref.racine, p) ?? p)
      if (!motif || !asked.length) return 'revo-flow verif : donne « fichiers » (les tests gelés à dégeler) et « motif » (pourquoi le test est faux).'
      const targets = g.gel.filter(x => asked.some(p => unfreeze([x], p).length === 0))
      if (!targets.length) return `revo-flow verif : aucun de ces fichiers n’est gelé (gelés : ${g.gel.map(x => x.p).join(', ') || 'aucun'}).`
      const { answer } = await askGate(
        cx,
        g,
        `L’orchestrateur demande de dégeler ${targets.map(x => x.p).join(', ')} : « ${motif} ». Dégeler ?`,
        ['Dégeler', 'Garder gelé'],
        { headless: 'Garder gelé', dismissed: 'Garder gelé' },
        'Dégeler un test ?',
      )
      if (answer !== 'Dégeler') return 'revo-flow verif : l’utilisateur garde ces tests gelés ; corrige le code de production.'
      for (const x of targets) g.gel = unfreeze(g.gel, x.p)
      await persistVerif(cx, g)
      await setView(cx, g, { geles: g.gel.map(x => ({ p: x.p })) })
      return `revo-flow verif : ${targets.map(x => x.p).join(', ')} dégelé${targets.length > 1 ? 's' : ''} par l’utilisateur.`
    }
    case 'web': {
      const isAllowed = who === 'lead' || (!!e.agentId && cx.verifierAgents.has(e.agentId))
      if (!isAllowed) return 'revo-flow verif : l’action web est réservée au vérificateur.'
      // Une app mobile : la preuve à l'exécution de ce projet est la preuve mobile, pas un serveur de dev.
      const app = await mobileAppOf(cx, g.ref).catch(cx.avale('mobile.detection'))
      if (app) return `revo-flow verif : ce projet est une app mobile ${frameworkLabel(app.framework)} (${app.origine}) : sa preuve à l’exécution passe par l’action mobile, pas web. Appelle action "mobile".`
      return webTool(cx, g, flow.isStopped === true)
    }
    case 'mobile': {
      const isAllowed = who === 'lead' || (!!e.agentId && cx.verifierAgents.has(e.agentId))
      if (!isAllowed) return 'revo-flow verif : l’action mobile est réservée au vérificateur.'
      return mobileTool(cx, g, flow.isStopped === true)
    }
    default:
      return `revo-flow verif : action « ${action} » inconnue (lancer, resultat, commandes, exception, degeler, web, mobile).`
  }
}

/** Arrête les preuves à l'exécution d'une porte : le serveur de dev (web) et l'app sur l'appareil (mobile). */
export async function stopProofs(cx: PorteCx, g: Gate | undefined) {
  await stopWeb(cx, g)
  await stopMobile(cx, g)
}
