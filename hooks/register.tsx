/**
 * Le cœur du mod : commande /revo-flow, outils plan, step, cache, verif, papercut et gout, suivi des agents (lancement, attente, relance, arrêt,
 * agent qui semble bloqué), vérification du flow (commandes confirmées, base de référence, porte de fin, tests gelés, vérificateur) et rendu
 * du panneau.
 */
import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, PluginOptions, Register, SessionContextUsage } from 'claude-code'

import type { Activity, Context, Flow, FlowAgent, FlowBudget, Lead } from '../types'
import type { AgentDef, CatalogueIo } from '../types/agents'
import type { VerifJournal, VerifMode, VerifView } from '../types/verif'
import { computeStats, tokensOf } from './cache/graph'
import { catalogue, catalogueBrief, trouveAgent } from './agents/catalogue'
import { buildMechanical, loadGraph, normalizePath, parseStatus, resolveProject, type Io } from './cache/store'
import { etatSousLePrefixe, type GitFlow } from './livraison'
import { fichiersRapport } from './rapport'
import {
  BUILDER,
  INDEXER,
  INDEXER_PROMPT,
  agentCacheExtract,
  agentCacheMode,
  cacheRecap,
  cacheTool,
  closeFlowCache,
  creeCacheEtat,
  graphOf,
  learnAtEnd,
  noteRead,
  noteToolOutput,
  refreshStats,
  saveVerif,
  served,
  staleGraph,
  startFlowCache,
  type CacheCall,
} from './cache/flux'
import { cacheCommand, syncBuilders, type CommandeCx } from './cache/commande'
import {
  CACHE_TOOL,
  EMPTY,
  GOUT_TOOL,
  MODELS,
  PAPERCUT_TOOL,
  PLAN_TOOL,
  PLUGIN,
  STEP_TOOL,
  VERIFIER_TYPE,
  VERIF_TOOL,
  addUsage,
  agentBrief,
  allFinished,
  applyStep,
  applyTodos,
  bashReadFile,
  costUsd,
  dayKey,
  describeCall,
  dispatchText,
  draftTitle,
  estLeger,
  euros,
  findAgent,
  finishTasks,
  reworkTasks,
  reworkTitle,
  firstSentence,
  pauseTasks,
  leadBrief,
  flowPercent,
  flowRecap,
  fmtDuration,
  isTally,
  isTester,
  isVerifier,
  matchAgent,
  modelLabel,
  parsePlan,
  planMarkdown,
  planQuestion,
  refusApercu,
  progress,
  remainingTasks,
  shortPath,
  slug,
  total,
  weekKey,
  historyText,
  agentDeps,
  failedDeps,
  failedDepsNote,
  launchDenial,
  runningTwin,
  outOfScope,
  readyAgents,
  readyText,
  observeStep,
  type PlanInput,
  type Usage,
} from './lib'
import {
  DesktopBand,
  DesktopPane,
  MobileBand,
  MobilePane,
  TerminalBand,
  TerminalPane,
  TerminalTurnLine,
  pixels,
  type PaneActions,
  type ViewData,
} from './ui/views'
import { brancheParDefaut, dossiersDuPush, mergeDenial, refusPrudent, type MergeContexte } from './merge'
import { BUDGET_CHOIX, budgetAction, budgetAlert, budgetOption, budgetQuestion, budgetSegment, flowCost, raise } from './budget'
import { COFFRE_TOOL, coffreActif, coffreOptions } from './coffre'
import type { CoffreOptions } from '../types/coffre'
import { doctorText, isCodeMode, manifestsOf, pluginVersion, versionText, type DoctorInput } from './doctor'
import { faitErreur, noteErreur, erreursDoctor, readErreurs, type Avale, type ErreurAvalee } from './erreurs'
import { MANIFESTES, SONDES, WORKFLOWS, detectCommands, flutterVersionTrap, fvmVersion, manifestPaths, needsConfirm, withoutCrap, workflowsDe } from './verif/detect'
import { TESTER_BRIEF, VERIFIER_PROMPT, refusVerificateur, verifierBashAllowed } from './verif/garde'
import { withShell } from './verif/scope'
import { DEVTOOLS_MCP_PAQUET, isScreenshotCall, isWebTool, webToolDenial } from './verif/web'
import { MOBILE_MCP, MOBILE_MCP_PAQUET, isMobileMcpTool, mobileToolDenial } from './verif/mobile'
import { editDenial, ensureGate, freezeTester, hashFiles, isGreen, porteRepli, readVerdicts, restoreVerif, startVerif, stopGate, stopProofs, verifJournal, verifSegment, verifTool, verifierBrief, verifierRunning } from './verif/porte'
import { STOP_SAUTE_KEY, departDe, noteStopSaute, persistVerif, racineDe, readStopSaute, verifOfGraph, type Gate, type PorteCx } from './verif/porte-base'
import { keepCapture, webDispo } from './verif/web-flux'
import { MOBILE_TOOL, mobileActionTool, mobileDispo, mobilePrecoce } from './verif/mobile-flux'
import { adopteWorktree, worktreePour } from './flux/worktree-io'
import { resumedFlow, snapshotKey, snapshotOf, type FlowSnapshot } from './reprise'
import { livraisonDispo, livrer, type LivraisonCx } from './flux/livraison-io'
import { GARDE_OUTILS, ajouteGarde, gardeDenial, gardeOption, type GardeCx, type GardeEvent, type GardeMode } from './flux/garde-io'
import { commandeTests, pauseArgv, pauseAvecRepli, prendreVerrou, refusTests, refusVerrou, verrouChemin, type VerrouIo } from './garde-tests'
import { JOURNAL_KEY, journalize, planBudget, writePlanFile, writeRapport, type JournalCx } from './flux/journal-io'
import { agentPapercuts, creePapercutsEtat, papercutTool, papercutsCommand, rearmTrajectoire, startPapercuts, stewardCommand, trackTrajectoire, type PapercutsCx } from './flux/papercuts-io'
import { offerResume, repriseConsignes, type RepriseCx } from './flux/reprise-io'
import { agentCoffre, coffreDoctor, coffreTool, creeCoffreEtat, horsTrajectoire, startCoffre, type CoffreAppel, type CoffreCx } from './flux/coffre-io'
import { finCoffre, type CoffreNoteCx } from './flux/coffre-note-io'
import { goutCommand, goutTool, startGout, type GoutCx } from './flux/gout-io'
import { agentImages, imagesDeLaDemande, imagesDuMessage, repereDemande, type ImagesCx } from './flux/images-io'
import { imagesPlan } from './images'
import { conseilClaude } from './version-claude'
import { bilanCommand, type BilanCx } from './flux/bilan-io'
import { errText, relTo, text } from './util'

type $ = EngineInterface

const PANE = 'revo-flow'
const LEAD0: Lead = { modelId: '', tokens: EMPTY, costUsd: 0 }

// ── État partagé (redessine les vues quand il change) ────────────────────

const flowA = atom({ plugin: 'revo-flow', key: 'flow' } as const, null)
const leadA = atom({ plugin: 'revo-flow', key: 'lead' } as const, LEAD0)
const isBusy = atom({ plugin: 'revo-flow', key: 'isBusy' } as const, false)
const tokens = atom({ plugin: 'revo-flow', key: 'tokens' } as const, null)
const limits = atom({ plugin: 'revo-flow', key: 'limits' } as const, [])
const sessionUsage = atom({ plugin: 'revo-flow', key: 'session' } as const, EMPTY)
const entries = atom({ plugin: 'revo-flow', key: 'entries' } as const, [])
const lastTurnA = atom({ plugin: 'revo-flow', key: 'lastTurn' } as const, null)
const contextA = atom({ plugin: 'revo-flow', key: 'context' } as const, null)
const sessionCostA = atom({ plugin: 'revo-flow', key: 'sessionCostUsd' } as const, 0)
const cacheStatsA = atom({ plugin: 'revo-flow', key: 'cacheStats' } as const, null)
const flowCacheA = atom({ plugin: 'revo-flow', key: 'flowCache' } as const, null)
const cacheOpenA = atom({ plugin: 'revo-flow', key: 'cacheOpen' } as const, false)
const verifA = atom({ plugin: 'revo-flow', key: 'verif' } as const, null)
const verifFlowA = atom({ plugin: 'revo-flow', key: 'verifFlow' } as const, null)
const papercutsA = atom({ plugin: 'revo-flow', key: 'papercuts' } as const, null)

/** Les options du plugin (userConfig), fixées pour ce chargement : un changement recharge le module. */
const opts = {
  validerPlan: true,
  conflits: 'avertir' as 'avertir' | 'refuser',
  notifier: true,
  cache: true,
  verif: 'bloquer' as VerifMode,
  crap: true,
  agents: true,
  web: 'extension' as 'extension' | 'devtools' | 'off',
  mobile: 'appareil' as 'appareil' | 'mcp' | 'off',
  gardeMerge: true,
  /** Les garde-fous du flow (v3.10) : avertir (toast, l'appel passe), refuser (l'appel est refusé), off. */
  garde: 'avertir' as GardeMode,
  /** La livraison (v3.4) : proposer la PR en fin de flow vérifié. */
  livraison: true,
  /** La revue d'architecture obligatoire du vérificateur (v3.2). */
  architecture: true,
  /** Le mode léger : un plan d'un seul agent, 1 ou 2 fichiers déclarés, sans critère, se contente de la porte (pas de revue d'architecture). */
  leger: true,
  /** Le budget par flow (v3.6) : auto (2 × l'estimation), off, ou un plafond en euros (« 12,5 »). */
  budget: 'auto',
  /** Les papercuts (v3.7) : l'outil papercut, les papercuts connus dans les briefs, la trajectoire des agents et l'alerte d'agent bloqué. */
  papercuts: true,
  /** Le coffre Obsidian (v3.9) : sans chemin, l'intégration est éteinte et revo-flow se comporte comme en 3.8.0. */
  coffre: { chemins: [], ecriture: true, dossier: 'revo-flow/Flows', exclus: [] } as CoffreOptions,
}

/** Les erreurs avalées par les `.catch` de revo-flow, gardées dans le store (ERREURS_KEY) d'une session à l'autre : /revo-flow doctor les montre (hooks/erreurs.ts). */
let erreursAvalees: ErreurAvalee[] = []
/** La clé du store où vit le journal des erreurs avalées. */
const ERREURS_KEY = 'erreurs'
/** La dernière heure lue sur l'horloge du moteur ($.clock.now, en ms) : avale est synchrone et ne peut pas l'attendre. 0 = pas encore lue. */
let heureConnue = 0
/** L'écriture du journal dans le store, branchée au démarrage de la session (brancheErreurs) ; absente avant. */
let sauveErreurs: ((list: ErreurAvalee[]) => void) | undefined

/** Garde la trace d'une erreur avalée, puis rend le repli (undefined par défaut) : `.catch(avale('livraison.rapport'))` ne change rien d'autre. */
const avale: Avale = (ou, repli) => err => {
  erreursAvalees = noteErreur(erreursAvalees, faitErreur(ou, err, heureConnue ? new Date(heureConnue).toISOString() : ''))
  sauveErreurs?.(erreursAvalees)
  return repli as never
}

/** Au démarrage : l'heure du moteur, le journal des sessions précédentes (fusionné avec ce qui a déjà été noté), puis l'écriture à chaque erreur. */
async function brancheErreurs($: $) {
  heureConnue = await $.clock.now()
  const stockees = readErreurs(await $.store.get(ERREURS_KEY).catch(() => undefined))
  erreursAvalees = erreursAvalees.reduce((list, e) => noteErreur(list, e), stockees)
  // Un échec d'écriture du journal n'est pas noté dans le journal lui-même (il s'y réécrirait sans fin).
  sauveErreurs = list => void $.store.set(ERREURS_KEY, list).catch(() => undefined)
}

/** Les agents installés sur ce Claude Code (projet, dossier personnel, plugins), lus au lancement du flow ; vide sans l'option agents. */
let agentsInstalles: AgentDef[] = []
/** Les types que le plan accepte toujours, catalogue ou non : les natifs de Claude Code et le vérificateur. */
const BASE_TYPES = ['general-purpose', 'Explore', 'Plan', 'claude-code-guide', VERIFIER_TYPE] as const

/** Les agents prévus déjà attribués à un appel Agent : deux lancements en parallèle ne prennent jamais le même. */
const claimed = new Set<string>()
/** Le tour en cours de l'orchestrateur, pour pouvoir l'interrompre ($.turn.abort ne prend que celui-là). */
let leadTurnId: string | undefined
/**
 * Le tour de l'orchestrateur attend encore son classic.Stop (v3.10) : vrai à son turn.start, faux dès que le hook Stop de revo-flow a
 * tourné. Encore vrai à la conclusion : un autre plugin l'a sauté, la porte passe par le repli (concludeFlow).
 */
let stopAttendu = false
/** Le toast du Stop sauté, une fois par session. */
let stopSauteDit = false
/** Les éclaireurs (Explore avant le plan) : hors des agents prévus, leurs tokens et leur coût comptent pour l'orchestrateur. */
const scouts = new Set<string>()
/** Les tours de l'orchestrateur interrompus par stopAll : leur fin appartient à l'ancien flow, pas à celui qui l'a remplacé. */
const stoppedTurns = new Set<string>()
/** La validation du plan en attente : les boutons du panneau peuvent y répondre à la place du dialogue. */
let pendingDecision: ((d: Decision) => void) | undefined
/** La réponse à la validation du plan ; note = ce que l'utilisateur a tapé à la place d'un choix. */
type Decision = { isLaunched: boolean; note?: string }
/** Le dialogue de validation ouvert : sa question, et le plan en markdown à montrer en aperçu à côté des choix. */
let pendingPreview: { question: string; markdown: string } | undefined
/** La vérification périodique de l'état des agents tourne-t-elle déjà (une par chargement du module) ? */
let isWatching = false

function watchAgents($: $) {
  if (isWatching) return
  isWatching = true
  $.clock.every(3000, () => void syncAgents($).then(() => tick($)).catch(avale('agents.suivi')))
}

/** Un agent au travail sans aucune requête depuis ce délai : prévenu une fois (toast et notification). */
const IDLE_WARN_MS = 180_000
/** Les agents déjà signalés inactifs (agentId), pour ne prévenir qu'une fois par silence. */
const idleWarned = new Set<string>()
/** La dernière ligne d'état posée, pour ne la réécrire que si elle change. */
let statusLine: string | undefined

/**
 * Toutes les 3 s : les durées et « inactif depuis » avancent seules (redessin tant qu'un agent tourne), un agent
 * silencieux depuis IDLE_WARN_MS est signalé une fois, et la ligne d'état sous le prompt suit le flow.
 */
async function tick($: $) {
  const flow = await read($, flowA)
  const running = flow?.agents.filter(a => a.status === 'running') ?? []
  if (running.length) $.ui.invalidate('ui.render')
  const now = await $.clock.now()
  heureConnue = now
  for (const a of running) {
    if (!a.agentId || a.lastActiveAt === undefined) continue
    if (now - a.lastActiveAt < IDLE_WARN_MS) {
      idleWarned.delete(a.agentId)
      continue
    }
    if (idleWarned.has(a.agentId)) continue
    idleWarned.add(a.agentId)
    $.ui.toast(`revo-flow : « ${a.name} » inactif depuis ${fmtDuration(now - a.lastActiveAt)}`, { timeoutMs: 10_000 })
    await notify($, `« ${a.name} » inactif depuis ${fmtDuration(now - a.lastActiveAt)} : bloqué ? /revo-flow statut, ou Arrêter dans le panneau`)
  }
  // Pendant une commande de vérification, sa ligne passe devant celle du flow.
  const line = verifStatus ?? (flow && flow.phase !== 'done' ? await statusOf($, flow, running.length) : undefined)
  if (line !== statusLine) {
    statusLine = line
    $.ui.status(line)
  }
}

/** La ligne d'état sous le prompt : « revo-flow · titre · 62 % · 3 actifs · 0,41 € », « … · 0,41 € / 1,80 € » avec un plafond de budget. */
async function statusOf($: $, flow: Flow, running: number) {
  const cost = flowCost(flow, await read($, leadA))
  const step = flow.phase === 'planning' ? 'plan en préparation' : flow.phase === 'dispatch' ? 'plan à valider' : `${flowPercent(flow)} %`
  return `revo-flow · ${flow.title} · ${step}${running ? ` · ${running} actif${running > 1 ? 's' : ''}` : ''} · ${budgetSegment(cost, flow.budget?.plafond)}`
}

// ── Flow ─────────────────────────────────────────────────────────────────

function setFlow($: $, change: (f: Flow) => Flow) {
  return update($, flowA, f => (f ? change(f) : f)).finally(() => void saveFlow($).catch(avale('flow.sauvegarde')))
}

/** La clé du dernier instantané écrit par ce module : effacée quand son flow finit, est arrêté ou remplacé. */
let savedId: string | undefined
/** Une écriture de l'instantané en cours ; again : le flow a encore changé pendant, une écriture de plus suffira. */
const saving = { isBusy: false, again: false }

/**
 * L'instantané du flow dans le store (reprise après redémarrage, reprise.ts) : réécrit à chaque changement du flow, effacé quand
 * il passe en done, est arrêté ou remplacé. Les écritures ne se chevauchent pas : celles demandées pendant une écriture n'en
 * font qu'une, avec l'état le plus récent.
 */
async function saveFlow($: $) {
  if (saving.isBusy) {
    saving.again = true
    return
  }
  saving.isBusy = true
  try {
    do {
      saving.again = false
      const flow = await read($, flowA)
      const live = flow && flow.phase !== 'done' && !flow.isStopped ? flow : null
      if (savedId && savedId !== live?.id) {
        await $.store.delete(snapshotKey(savedId))
        savedId = undefined
      }
      if (!live) continue
      const more = { verif: await read($, verifA), verifFlow: await read($, verifFlowA), flowCache: await read($, flowCacheA) }
      await $.store.set(snapshotKey(live.id), snapshotOf(await $.clock.now(), live, await read($, leadA), await read($, entries), more))
      savedId = live.id
    } while (saving.again)
  } finally {
    saving.isBusy = false
  }
}

function setAgent($: $, key: string, change: (a: FlowAgent) => FlowAgent) {
  return setFlow($, f => ({ ...f, agents: f.agents.map(a => (a.key === key ? change(a) : a)) }))
}

/** Qui agit : « lead » pour le fil principal, la clé de l'agent prévu pour un sous-agent du flow, rien sinon. */
function whoIs(flow: Flow, agentId: string | undefined) {
  if (!agentId) return 'lead'
  return flow.agents.find(a => a.agentId === agentId)?.key
}

async function setActivity($: $, who: string, patch: Activity) {
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Activity
  if (who === 'lead') await update($, leadA, l => ({ ...l, ...clean }))
  else await setAgent($, who, a => ({ ...a, ...clean }))
}

/** Le dernier segment d'un chemin : le nom du dossier. */
const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''

async function gitBranch($: $, root: string) {
  try {
    const r = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, timeoutMs: 5000 })
    return r.exitCode === 0 ? r.stdout.trim() : ''
  } catch {
    return ''
  }
}

/** L'en-tête projet · branche : le dépôt de la session, sinon le nom du dossier courant sans branche. */
async function projectHeader($: $): Promise<{ project: string; branch: string }> {
  let cwd = ''
  try {
    cwd = (await $.fs.stat('.', { resolve: true })).realPath ?? ''
  } catch {
    // dossier illisible : on s'en passe
  }
  const repo = await $.session.repo().catch(() => null)
  if (!repo) return { project: baseName(cwd), branch: '' }
  // La racine d'un worktree est celle du dépôt principal : la branche se lit là où l'on travaille.
  return { project: baseName(repo.root), branch: await gitBranch($, cwd || repo.root) }
}

/**
 * La garde anti-merge (v3.3) : le texte du refus d'une commande Bash ou PowerShell qui fusionnerait une PR ou une MR, ou
 * pousserait sur une branche protégée ou sans branche nommée. Pour une commande qui pousse, la branche par défaut est lue
 * avec git dans le dossier du push (les `cd` et `git -C` qui le précèdent, depuis le dossier de la session) ; main et master
 * sont protégées de toute façon.
 */
async function mergeCheck($: $, command: string, shell: 'bash' | 'powershell'): Promise<string | undefined> {
  const cible = dossiersDuPush(command, shell)
  const ctx: MergeContexte = { shell }
  if (cible?.connu) {
    try {
      const cwd = (await $.fs.stat('.', { resolve: true })).realPath ?? ''
      if (cwd) {
        const r = await $.process.run(['git', ...cible.dossiers.flatMap(d => ['-C', d]), 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd, timeoutMs: 5000 })
        if (r.exitCode === 0) ctx.defaut = brancheParDefaut(r.stdout)
      }
    } catch {
      // sans git : main et master restent protégées
    }
  }
  return mergeDenial(command, ctx)
}

async function registerTools($: $) {
  await $.tool.register({
    name: 'plan',
    description:
      "revo-flow, réservé à l'orchestrateur : enregistre le plan de la demande et l'équipe de sous-agents (modèle, effort et tâches de chacun ; facultatifs : les agents qu'il attend et les fichiers qu'il modifiera). À appeler une fois, après avoir lu les specs et avant de lancer les agents.",
    inputSchema: {
      type: 'object',
      properties: {
        titre: { type: 'string', description: 'Titre court de la feature (3 à 8 mots)' },
        resume: { type: 'string', description: 'Le plan en 1 à 3 phrases' },
        agents: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            properties: {
              nom: { type: 'string', description: 'Nom court et unique, repris tel quel comme description de l’appel Agent' },
              role: { type: 'string' },
              type: { type: 'string', description: 'Type de sous-agent : general-purpose (défaut), Explore, revo-flow:verifier, ou le type d’un agent installé du catalogue' },
              modele: { type: 'string', enum: ['haiku', 'sonnet', 'opus'] },
              effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'] },
              pourquoi: { type: 'string', description: 'Pourquoi ce modèle et cet effort, en une phrase' },
              taches: {
                type: 'array',
                minItems: 1,
                maxItems: 12,
                items: {
                  type: 'object',
                  properties: {
                    titre: { type: 'string' },
                    type: { type: 'string', enum: ['analyse', 'codage', 'test', 'review', 'doc', 'deploy'] },
                  },
                  required: ['titre'],
                },
              },
              apres: {
                type: 'array',
                items: { type: 'string' },
                description: 'Facultatif : les noms des agents du plan qui doivent avoir fini avant lui (le vérificateur passe après tous, sans le dire)',
              },
              fichiers: {
                type: 'array',
                maxItems: 20,
                items: { type: 'string' },
                description: 'Facultatif : les chemins ou motifs, relatifs à la racine, qu’il modifiera (« hooks/verif/** ») ; deux agents ne déclarent le même que s’ils sont ordonnés par apres',
              },
            },
            required: ['nom', 'modele', 'effort', 'taches'],
          },
        },
        criteres: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string' },
          description:
            "Critères d'acceptation, 1 à 8 (facultatif) : une phrase chacun, vérifiable par une commande ou un test (« Un code promo expiré affiche une erreur sous le champ ») ; revo-flow les numérote C1 à C8",
        },
      },
      required: ['titre', 'agents'],
    },
    isDeferred: false,
  })
  await $.tool.register({
    name: 'step',
    description:
      'revo-flow : un sous-agent signale où il en est dans SA liste de tâches (numérotée à partir de 1). Fait avancer sa barre de progression. ' +
      'en_cours au début de chaque tâche clôt la précédente, et la dernière est close quand il finit : fait est inutile. ' +
      'attente : la tâche dépend du travail d’un autre agent du plan qui n’a pas fini (nomme-le dans « attend ») ; termine ensuite ta réponse en disant ce qui manque, revo-flow te relancera quand il aura fini.',
    inputSchema: {
      type: 'object',
      properties: {
        tache: { type: 'number', description: 'Numéro de la tâche, à partir de 1' },
        statut: { type: 'string', enum: ['en_cours', 'fait', 'echec', 'attente'] },
        attend: { type: 'string', description: 'Avec statut attente : le nom de l’agent du plan dont tu attends le travail, ou ce qui manque' },
      },
      required: ['tache', 'statut'],
    },
    isDeferred: false,
  })
  if (opts.verif !== 'off') await registerVerifTool($)
  if (opts.verif !== 'off' && opts.mobile !== 'off') await registerMobileTool($)
  if (opts.papercuts) await registerPapercutTool($)
  await registerGoutTool($)
  await registerCoffreTool($)
}

/** L'outil gout (v3.13) : l'orchestrateur note chaque refus de l'utilisateur et son pourquoi, rappelés aux flows suivants. */
async function registerGoutTool($: $) {
  await $.tool.register({
    name: 'gout',
    description:
      'revo-flow, réservé à l’orchestrateur : le goût de l’utilisateur. Appelle-le dès que l’utilisateur refuse ou fait refaire un résultat (« non », « refais », « pas comme ça », PR refusée, maquette rejetée) : action noter, ce qui a été refusé (refus), pourquoi en une phrase (pourquoi), et la règle qui s’en dégage si elle est claire (regle : « toujours … » ou « jamais … »). Sans secret. Le goût est gardé pour le projet (ou pour tous les projets avec portee global) et rappelé au début des flows suivants.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['noter'] },
        refus: { type: 'string', description: 'Ce qui a été refusé ou fait refaire (300 caractères au plus)' },
        pourquoi: { type: 'string', description: 'Pourquoi, en une phrase' },
        regle: { type: 'string', description: 'Facultatif : la règle qui s’en dégage, « toujours … » ou « jamais … »' },
        portee: { type: 'string', enum: ['projet', 'global'], description: 'projet (défaut) : ce dépôt seulement ; global : tous les projets' },
      },
      required: ['action', 'refus', 'pourquoi'],
    },
    isDeferred: false,
  })
}

/** L'outil coffre (v3.9) : seulement avec au moins un chemin de coffre ; sans, les outils sont ceux de la 3.8.0. */
async function registerCoffreTool($: $) {
  if (!coffreActif(opts.coffre)) return
  await $.tool.register({
    name: 'coffre',
    description:
      'revo-flow : le coffre Obsidian du mainteneur (contexte humain : décisions, conventions, pièges ; pas le code). Actions : chercher (requete : mots-clés → 10 notes au plus, une ligne chacune) ; lire (note : nom ou chemin relatif au coffre → frontmatter, corps par parties de 2 000 tokens, liens et rétroliens ; partie : la suite) ; noter (orchestrateur, en fin de flow, avant de conclure : resume, fait, decisions, pieges, liens ; la note est écrite dans le coffre après la porte, avec son verdict ; un nouvel appel remplace le précédent). Chaque appel porte tout ce qu’il faut : aucun ne dépend du précédent.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['chercher', 'lire', 'noter'] },
        requete: { type: 'string', description: 'chercher : mots-clés' },
        note: { type: 'string', description: 'lire : nom, alias ou chemin de la note, relatif au coffre' },
        partie: { type: 'number', description: 'lire : la partie du corps, à partir de 1 (défaut 1)' },
        resume: { type: 'string', description: 'noter : une ou deux phrases, ce qui a changé et pourquoi' },
        fait: { type: 'array', items: { type: 'string' }, description: 'noter : ce qui a été fait' },
        decisions: { type: 'array', items: { type: 'string' }, description: 'noter : les décisions prises et pourquoi' },
        pieges: { type: 'array', items: { type: 'string' }, description: 'noter : les pièges rencontrés' },
        liens: { type: 'array', items: { type: 'string' }, description: 'noter : les notes du coffre à lier (noms)' },
      },
      required: ['action'],
    },
    isDeferred: false,
  })
}

/** L'outil papercut (v3.7) : un agent signale ce qui le gêne, gardé par projet et rappelé aux flows suivants. */
async function registerPapercutTool($: $) {
  await $.tool.register({
    name: 'papercut',
    description:
      'revo-flow : signale une friction qui t’a coûté des essais (option refusée, erreur silencieuse, doc fausse, test instable, outil qui ne fait pas ce qu’il dit), puis continue autrement. Elle est gardée pour le projet et rappelée aux flows suivants : dis ce que tu essayais (quoi), ce que tu attendais (attendu), ce qui s’est passé (obtenu), ce qui corrigerait la cause (correctif) et comment tu t’en es sorti (contournement).',
    inputSchema: {
      type: 'object',
      properties: {
        cible: {
          type: 'string',
          enum: ['projet', 'revo-flow', 'outil'],
          description: 'projet : le dépôt (commande, script, doc, test) ; revo-flow : le mod lui-même ; outil : un outil de Claude Code ou un MCP',
        },
        outil: { type: 'string', description: 'L’outil ou la commande en cause : « Bash », « npm run lint », « mcp__x__y »' },
        quoi: { type: 'string', description: 'Ce que tu essayais de faire (300 caractères au plus)' },
        attendu: { type: 'string', description: 'Ce que tu attendais' },
        obtenu: { type: 'string', description: 'Ce qui s’est passé : l’erreur ou le comportement, en une phrase' },
        correctif: { type: 'string', description: 'Ce qui corrigerait la cause' },
        contournement: { type: 'string', description: 'Comment tu t’en es sorti, utile aux flows suivants' },
      },
      required: ['quoi', 'obtenu'],
    },
    isDeferred: false,
  })
}

/** L'outil mobile (v3.1) : ce que le vérificateur fait sur l'appareil pendant la preuve mobile, sous les yeux de l'utilisateur. */
async function registerMobileTool($: $) {
  await $.tool.register({
    name: 'mobile',
    description:
      'revo-flow : la preuve mobile (vérificateur seulement, après mcp__revo-flow__verif action mobile). Actions : capture (écrit capture-n.png dans les sorties du flow : lis-la avec Read pour la voir) ; arbre (les vues à l’écran, texte, id et centre de chacune ; Android) ; journal (exceptions, débordements et erreurs de l’app, erreurs logcat) ; toucher (x, y) ; glisser (x1, y1, x2, y2) ; texte (texte saisi dans le champ qui a le focus) ; touche (retour, accueil, entree). L’utilisateur regarde l’appareil en direct : une action à la fois, puis une capture.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['capture', 'arbre', 'journal', 'toucher', 'glisser', 'texte', 'touche'] },
        x: { type: 'number', description: 'toucher : abscisse en pixels de l’écran (centre donné par arbre)' },
        y: { type: 'number', description: 'toucher : ordonnée en pixels' },
        x1: { type: 'number', description: 'glisser : départ' },
        y1: { type: 'number' },
        x2: { type: 'number', description: 'glisser : arrivée' },
        y2: { type: 'number' },
        texte: { type: 'string', description: 'texte : ce qui est saisi' },
        touche: { type: 'string', enum: ['retour', 'accueil', 'entree'], description: 'touche : la touche pressée' },
      },
      required: ['action'],
    },
    isDeferred: false,
  })
}

/** L'outil verif (v2) : la vérification du flow, pour les agents (lancer, resultat) et l'orchestrateur (commandes, exception, degeler). */
async function registerVerifTool($: $) {
  await $.tool.register({
    name: 'verif',
    description:
      "revo-flow : la vérification du flow (lint, typage, tests liés ; comparée à la base de référence, seules les erreurs nouvelles comptent). Actions : lancer (orchestrateur : tout le flow, ou ceux de « fichiers » ; un sous-agent ne vérifie pas, la porte le fait une fois quand tous ont fini) ; resultat (le dernier rapport de la porte de fin) ; commandes (orchestrateur : commandes = la liste complète corrigée, ou commande + exclus = motifs de tests à exclure ; toujours reposée à l'utilisateur) ; exception (orchestrateur, motif → l'utilisateur décide de terminer malgré la porte rouge, un critère ko ou la revue d’architecture ko, ou non) ; degeler (orchestrateur, fichiers + motif → l'utilisateur décide de dégeler des tests gelés) ; web : (vérificateur, projet web) demande le serveur de dev pour la preuve web → l’URL à utiliser, ou pourquoi non ; mobile : (vérificateur, app Flutter, React Native ou Expo) demande l’app sur un appareil (téléphone branché, émulateur ou simulateur) → quand elle est à l’écran, ou pourquoi non. Ta tâche dit laquelle des deux vaut pour ce projet.",
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['lancer', 'resultat', 'commandes', 'exception', 'degeler', 'web', 'mobile'] },
        fichiers: { type: 'array', items: { type: 'string' }, description: 'lancer : tes fichiers (défaut : ceux que tu as modifiés) ; degeler : les tests gelés à dégeler' },
        commandes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              outil: { type: 'string', enum: ['lint', 'typage', 'tests', 'format', 'generation', 'qualite'] },
              argv: {
                type: 'array',
                items: { type: 'string' },
                description: 'La commande mot à mot, sans shell ; "{fichiers}" = les fichiers du flow, "{sorties}" = le dossier des sorties du flow ; vide pour la commande crap',
              },
              portee: { type: 'string', enum: ['fichiers', 'lies', 'projet'] },
              format: { type: 'string', enum: ['eslint-json', 'tsc', 'vitest-json', 'jest-json', 'biome', 'dart-machine', 'flutter-json', 'texte', 'bun-test', 'crap'] },
              seuil: { type: 'number', description: 'Commande crap (outil qualite, format crap) : le seuil du score CRAP, 30 par défaut' },
              declencheur: { type: 'string', description: 'Motif glob : la commande ne tourne que si un fichier du flow y correspond' },
              exclus: { type: 'array', items: { type: 'string' } },
            },
            required: ['id', 'outil', 'argv', 'portee'],
          },
          description: 'commandes : la liste complète corrigée',
        },
        commande: { type: 'string', description: 'commandes : l’id de la commande dont exclure des tests' },
        exclus: { type: 'array', items: { type: 'string' }, description: 'commandes : motifs de tests à exclure (tests qui demandent un service)' },
        motif: { type: 'string', description: 'exception, degeler : pourquoi, en une phrase' },
      },
      required: ['action'],
    },
    isDeferred: false,
  })
}

/** Le nom du serveur MCP Chrome DevTools déclaré pour le vérificateur (option web devtools) : ses outils sont mcp__chrome-devtools__*. */
const DEVTOOLS_MCP = 'chrome-devtools'

/**
 * Le vérificateur (lot 2) : Sonnet medium, lecture seule (Edit, Write et NotebookEdit retirés ; son Bash est filtré dans
 * tool.call), prompt calibré. Proposé au modèle seulement pendant un flow vérifié (agent.offer).
 */
/** Le type revo-flow:verifier a été enregistré : sans lui, la revue d'architecture ne peut pas être exigée. */
let hasVerifier = false

async function registerVerifier($: $) {
  if (opts.verif === 'off') return
  const spec = {
    name: 'verifier',
    description:
      'revo-flow : vérificateur en lecture seule. Juge chaque critère d’acceptation du plan (ok, ko, non vérifiable) avec une preuve exécutée, et l’architecture du code de la branche (étape ARCHI, obligatoire à chaque flow). À lancer quand les implémenteurs ont fini.',
    prompt: VERIFIER_PROMPT,
    disallowedTools: ['Edit', 'Write', 'NotebookEdit'],
    model: 'sonnet' as const,
    effort: 'medium' as const,
  }
  // Option web devtools : le serveur MCP Chrome DevTools (navigateur isolé) ; option mobile mcp : le serveur mobile-mcp. Déclarés pour le
  // vérificateur seul (AgentSpec.mcpServers, cc:512) ; refusés par cette version de Claude Code, le vérificateur est enregistré sans eux
  // (l'extension et l'outil mobile de revo-flow restent possibles).
  const mcpServers: Record<string, { command: string; args: string[] }> = {}
  if (opts.web === 'devtools') mcpServers[DEVTOOLS_MCP] = { command: 'npx', args: ['-y', DEVTOOLS_MCP_PAQUET, '--isolated'] }
  if (opts.mobile === 'mcp') mcpServers[MOBILE_MCP] = { command: 'npx', args: ['-y', MOBILE_MCP_PAQUET] }
  if (Object.keys(mcpServers).length) {
    try {
      await $.agent.register({ ...spec, mcpServers } as never)
      hasVerifier = true
      return
    } catch (err) {
      avale('verificateur.mcp')(err)
      // repli ci-dessous
    }
  }
  try {
    await $.agent.register(spec)
    hasVerifier = true
  } catch {
    // sans agent.register (API plus ancienne), pas de vérificateur : la porte mécanique reste la référence
  }
}

// ── Tokens : session, jour, semaine ──────────────────────────────────────

async function loadTokens($: $) {
  const now = new Date(await $.clock.now())
  const dk = dayKey(now)
  const wk = weekKey(now)
  const day = await $.store.get(`day:${dk}`)
  const week = await $.store.get(`week:${wk}`)
  await update($, tokens, () => ({ dayKey: dk, weekKey: wk, day: isTally(day) ? day : EMPTY, week: isTally(week) ? week : EMPTY }))
}

async function recordUsage($: $, u: Usage | undefined) {
  if (!u) return
  await update($, sessionUsage, t => addUsage(t, u))
  const now = new Date(await $.clock.now())
  const dk = `day:${dayKey(now)}`
  const wk = `week:${weekKey(now)}`
  await $.store.set(dk, addUsage(await $.store.get(dk), u))
  await $.store.set(wk, addUsage(await $.store.get(wk), u))
  await loadTokens($)
}

/** Garde 60 jours et 8 semaines d'historique. */
async function purge($: $) {
  const now = await $.clock.now()
  const oldDay = `day:${dayKey(new Date(now - 60 * 86400000))}`
  const oldWeek = `week:${weekKey(new Date(now - 8 * 7 * 86400000))}`
  for (const key of await $.store.keys()) {
    if ((key.startsWith('day:') && key < oldDay) || (key.startsWith('week:') && key < oldWeek)) await $.store.delete(key)
  }
}

/** Une seule fois : reprend les cumuls jour/semaine de vel-parcours, pour ne pas repartir de zéro. */
async function migrate($: $) {
  if ((await $.store.get('migrated')) === true) return
  try {
    const home = (await $.env.get('USERPROFILE')) ?? ''
    const dir = `${home}/.claude/plugins/store`
    if (home) {
      for (const f of await $.fs.list(dir)) {
        if (f.kind !== 'file' || !f.name.startsWith('vel-parcours_') || !f.name.endsWith('.json')) continue
        const data = JSON.parse(await $.fs.read(`${dir}/${f.name}`)) as Record<string, unknown>
        for (const [key, value] of Object.entries(data)) {
          if ((key.startsWith('day:') || key.startsWith('week:')) && isTally(value)) await $.store.set(key, value)
        }
      }
    }
  } catch {
    // rien à reprendre
  }
  await $.store.set('migrated', true)
}

// ── Fichiers modifiés ────────────────────────────────────────────────────

/** Le texte que l'agent a écrit juste avant cet appel d'outil, dans le même tour. */
async function precedingText($: $, toolUseId: string | undefined, agentId: string | undefined) {
  const rows = agentId ? await $.session.messages({ agentId }) : await $.session.messages()
  if (!Array.isArray(rows)) return ''
  let i = rows.findIndex(m => m.role === 'assistant' && m.toolUses.some(t => t.tool_use_id === toolUseId))
  if (i < 0) i = rows.length - 1
  for (let j = i; j >= 0; j--) {
    const m = rows[j]!
    if (m.role === 'user' && !m.toolResults?.length) break
    if (m.role === 'assistant' && m.text.trim()) return m.text
  }
  return ''
}

async function setReason($: $, path: string, reason: string) {
  await update($, entries, list => list.map(x => (x.path === path ? { ...x, reason } : x)))
}

/**
 * Le fichier modifié entre dans la liste tout de suite, avec qui l'a modifié (pour repérer les conflits) ;
 * sa raison (le texte écrit juste avant) suit, hors de l'outil.
 */
async function markFile($: $, path: string, by: string, toolUseId: string | undefined, agentId: string | undefined) {
  const at = await $.clock.now()
  const rel = shortPath(path)
  await update($, entries, list => {
    const old = list.find(x => x.path === path)
    return [...list.filter(x => x.path !== path), { ...old, path, rel, reason: old?.reason ?? '…', count: (old?.count ?? 0) + 1, at, by }].slice(-100)
  })
  $.clock.after(0, async () => {
    try {
      const text = await precedingText($, toolUseId, agentId)
      await setReason($, path, text ? firstSentence(text) : '—')
    } catch (err) {
      avale('activite.raison')(err)
      await setReason($, path, '—')
    }
  })
}

/**
 * Un autre agent, encore au travail, a déjà modifié ce fichier : selon l'option « conflits », on prévient
 * (toast et marque sur l'entrée) ou on refuse (le texte du refus est renvoyé). Le fil principal n'est pas
 * un agent : ses propres modifications ne bloquent personne.
 */
async function checkConflict($: $, path: string, who: string): Promise<string | undefined> {
  const entry = (await read($, entries)).find(x => x.path === path)
  if (!entry?.by || entry.by === who) return undefined
  const other = (await read($, flowA))?.agents.find(a => a.key === entry.by && a.status === 'running')
  if (!other) return undefined
  if (opts.conflits === 'refuser') {
    return `revo-flow : ce fichier est en cours de modification par l’agent « ${other.name} » ; coordonne-toi ou attends sa fin (outil ${STEP_TOOL}, statut attente, attend = « ${other.name} »).`
  }
  $.ui.toast(`⚠ ${entry.rel} : fichier aussi modifié par « ${other.name} »`)
  await update($, entries, list =>
    list.map(x => (x.path === path ? { ...x, conflict: [...new Set([...(x.conflict ?? []), other.key])] } : x)),
  )
  return undefined
}

// ── Notifications ────────────────────────────────────────────────────────

/** Une notification système si l'option « notifier » est active ; quand elle ne part pas, un toast. */
async function notify($: $, text: string) {
  if (!opts.notifier) return
  try {
    const sent = await $.ui.notify(text, { title: 'revo-flow' })
    if (!sent.isSent) $.ui.toast(text)
  } catch (err) {
    avale('notification')(err)
    $.ui.toast(text)
  }
}

/**
 * $.ui.ask, avec deux replis distincts quand il rejette : `headless` sans personne à qui demander (-p, SDK),
 * `dismissed` quand l'utilisateur ferme le dialogue (Échap) ; fermer vaut toujours « ne rien faire ».
 */
async function askOr($: $, question: string, options: string[], fallback: { headless: string; dismissed: string }): Promise<string> {
  return (await askHow($, question, options, fallback)).answer
}

/**
 * La conclusion du flow (turn.complete de l'orchestrateur, tous les agents ont fini). v3.10 : si classic.Stop n'a pas tourné pour ce
 * tour (un plugin géré l'a sauté), la porte est jugée ici (porteRepli) ; un block relance l'orchestrateur au lieu de conclure. Sinon,
 * sans « apprendre » pendant le flow, une fiche minimale automatique (le filet), puis la fin ; pas de fiche pour un flow arrêté.
 */
async function concludeFlow($: $, flow: Flow, reason: string) {
  const repli = await porteRepli(porteCx($), { reason, stopAttendu }).catch(avale('porte.repli', { saute: false } as { saute: boolean; block?: string }))
  stopAttendu = false
  if (repli.saute) await noteStopSauteIn($)
  if (repli.block) {
    void $.prompt.submit({ text: repli.block, asUser: true }).catch(avale('prompt.relance'))
    return
  }
  if (!flow.isStopped) await learnAtEnd(fluxCx($), flow).catch(avale('cache.apprentissage'))
  await finishFlow($)
}

/** Le hook Stop sauté (v3.10) : compté dans le store (fois, dernière date) pour /revo-flow doctor, et un toast une fois par session. */
async function noteStopSauteIn($: $) {
  const le = new Date(await $.clock.now()).toISOString()
  const avant = await $.store.get(STOP_SAUTE_KEY).catch(() => undefined)
  await $.store.set(STOP_SAUTE_KEY, noteStopSaute(avant, le)).catch(avale('porte.stop-saute'))
  if (stopSauteDit) return
  stopSauteDit = true
  $.ui.toast('revo-flow : la porte de fin a été sautée par un autre plugin (hook Stop) ; repli actif : revo-flow la juge à la fin du tour.')
}

/**
 * Le flow est fini : phase done, heure de fin, et une notification avec la durée, le coût, les fichiers et la vérification
 * (« vérifié ✓ », « non vérifié (typecheck ✗) »). Une porte encore à lancer ou en cours (observateur : elle tourne après la
 * conclusion) ne retarde ni la notification ni la fin du tour : les journaux (graphe et store) l'attendent en fond.
 */
async function finishFlow($: $) {
  const flow = await read($, flowA)
  if (!flow || flow.phase === 'done') return
  const gitP = lireGitFin($, flow.id, flow.startedAt)
  gitFins.set(flow.id, gitP)
  // Seuls les derniers flows gardent leur relevé : un rapport attend sa porte, un flow suivant peut finir avant.
  for (const id of [...gitFins.keys()].slice(0, -5)) gitFins.delete(id)
  const now = await $.clock.now()
  await setFlow($, f => ({ ...f, phase: 'done', endedAt: now }))
  const lead = await read($, leadA)
  const cost = lead.costUsd + flow.agents.reduce((sum, a) => sum + a.costUsd, 0)
  // Les fichiers du flow comptés comme le rapport : selon git quand il répond, sinon les marques des outils.
  const racine = await projectRoot($).catch(() => undefined)
  const files = fichiersRapport({ entries: await read($, entries), ...(racine ? { racine } : {}), git: await gitP }).fichiers.length
  // Le serveur de dev de la preuve web s'arrête avec le flow, avant le journal (verifJournal) et le rapport : ils le disent arrêté,
  // captures comprises.
  await stopProofs(porteCx($), gate?.flowId === flow.id ? gate : undefined)
  const g = gate && gate.flowId === flow.id && !flow.isStopped && gate.mode !== 'off' ? gate : undefined
  // La porte de l'état final : déjà prête (porte bloquante passée au Stop), ou lancée maintenant en fond.
  const pending = g ? ensureGate(porteCx($)).catch(avale('porte.garde')) : undefined
  const isReady = !g || (g.porte?.fini === true && g.porte.seq === g.seq)
  const verifP: Promise<VerifJournal | undefined> = g ? pending!.then(() => verifJournal(g)) : Promise.resolve(gate && gate.flowId === flow.id && !flow.isStopped ? verifJournal(gate) : undefined)
  const blocked = flow.agents.filter(a => a.status === 'blocked').length
  const seg = g ? (isReady ? verifSegment(g) : 'vérification en cours') : ''
  const note = `${blocked ? ` · ${blocked} agent${blocked > 1 ? 's' : ''} en attente` : ''}${cacheEtat.endNote ? ` · ${cacheEtat.endNote}` : ''}`
  await notify($, `« ${flow.title} » ${flow.isStopped ? stoppedText(flow) : 'terminé'}${seg ? ` · ${seg}` : ''} · ${fmtDuration(now - flow.startedAt)} · ${euros(cost)} · ${files} fichier${files > 1 ? 's' : ''}${note}`)
  // Le bilan du coffre (v3.9) : la note de flow après la porte, que le journal et le rapport attendent ; undefined sans coffre.
  const coffreP = finCoffre(fluxCx($), { ...flow, endedAt: now }, lead, verifP).catch(avale('fin.coffre'))
  const journals = Promise.all([
    closeFlowCache(fluxCx($), verifP).catch(avale('fin.cache')),
    journalize(fluxCx($), { ...flow, endedAt: now }, lead, files, verifP, coffreP).catch(avale('fin.journal')),
    writeRapport(fluxCx($), { ...flow, endedAt: now }, lead, verifP, g ?? (gate?.flowId === flow.id ? gate : undefined), coffreP).catch(avale('fin.rapport')),
    coffreP,
  ])
  // La livraison (v3.4) : un flow vérifié propose sa PR une fois le rapport écrit (il en sera la description). En fond : la
  // question et le push ne retiennent pas la fin du tour, et une porte encore en cours la déclenche quand elle conclut.
  const livraison = () =>
    void journals
      .then(async ([, , rapport]) => livrer(fluxCx($), flow, await verifP.catch(avale('fin.verification')), g, rapport))
      .catch(err => {
        avale('livraison')(err)
        return $.ui.toast('revo-flow : la livraison a échoué ; rien n’a été fusionné.')
      })
  if (isReady) {
    await journals
    livraison()
    return
  }
  livraison()
  // Le résultat arrive après la notification : un toast le donne.
  void verifP
    .then(() => {
      const line = g ? verifSegment(g) : ''
      if (line) $.ui.toast(`revo-flow · « ${flow.title} » : ${line}`)
    })
    .catch(avale('fin.verification'))
}

/**
 * Ce que git voit maintenant dans le dépôt du flow : git status, les fichiers des commits du flow (git log depuis le commit de départ,
 * sans merge, sur la branche, depuis le début du flow : un commit fait pendant le flow vide le status, un pull n'est pas du flow) et,
 * parmi les fichiers marqués, ceux que git suit (git ls-files) ; avec ce qu'il voyait au lancement (la porte). Chemins ramenés au
 * projet quand il est un sous-dossier du dépôt (git rev-parse --show-prefix). 'sans-depart' : pas de porte, ou porte restaurée après un
 * rechargement (départ perdu) ; null : git absent, hors dépôt, sortie coupée ou commande en échec. Le rapport garde alors la liste des outils.
 */
async function lireGitFin($: $, flowId: string, debut: number): Promise<GitFlow> {
  const g = gate?.flowId === flowId ? gate : undefined
  if (!g || g.departInconnu) return 'sans-depart'
  try {
    // Le flow a écrit dans un worktree voisin du même dépôt (v3.15) : git se lit là.
    await adopteWorktree(porteCx($), g)
    return await etatGitDe($, g, debut)
  } catch (err) {
    avale('process.git')(err)
    return null
  }
}

type GitDuFlow = (args: string[]) => ReturnType<$['process']['run']>

/** L'état git de la fin du flow, lu dans le dossier de la porte (racine ou worktree voisin) ; null si status ou préfixe sont illisibles. */
async function etatGitDe($: $, g: Gate, debut: number): Promise<GitFlow> {
  const racine = racineDe(g)
  const git: GitDuFlow = args => $.process.run(['git', '-c', 'core.quotepath=false', ...args], { cwd: racine, timeoutMs: 15_000 })
  const [statut, prefixe] = await Promise.all([git(['status', '--porcelain', '-z', '--untracked-files=all']), git(['rev-parse', '--show-prefix'])])
  if (!sortieLue(statut) || !sortieLue(prefixe)) return null
  const etat = { statut: parseStatus(statut.stdout), depart: departDe(g), ...(await commitsDuFlow(git, g.commit, debut)), ...(await suivisDuFlow($, git, racine)) }
  return etatSousLePrefixe(etat, prefixe.stdout.trim())
}

/** Les fichiers des commits du flow (sans merge, sur la branche, depuis son début) ; rien sans commit de départ ou si git échoue. */
async function commitsDuFlow(git: GitDuFlow, commit: string, debut: number): Promise<{ commits?: Set<string> }> {
  if (!commit) return {}
  const r = await git(['log', '--no-merges', '--first-parent', `--since=${new Date(debut).toISOString()}`, '--name-only', '--format=', '-z', `${commit}..HEAD`])
  return sortieLue(r) ? { commits: cheminsZ(r.stdout) } : {}
}

/** Parmi les fichiers marqués par les outils, ceux que git suit ; rien sans marque ou si git échoue. */
async function suivisDuFlow($: $, git: GitDuFlow, racine: string): Promise<{ suivis?: Set<string> }> {
  const marques = await marquesRelatives($, racine)
  if (!marques.length) return {}
  const r = await git(['ls-files', '-z', '--', ...marques])
  return sortieLue(r) ? { suivis: cheminsZ(r.stdout) } : {}
}

/** Une sortie de git utilisable : code 0 et sortie entière. */
const sortieLue = (r: { exitCode: number | null; isStdoutTruncated?: boolean }) => r.exitCode === 0 && !r.isStdoutTruncated

/** Les chemins d'une sortie -z de git, normalisés. */
const cheminsZ = (out: string) => new Set(out.split('\0').map(s => s.replace(/^\n+/, '')).filter(Boolean).map(normalizePath))

/** Les fichiers marqués par les outils du flow, relatifs à la racine du projet ; ceux d'ailleurs sont écartés. */
async function marquesRelatives($: $, racine: string): Promise<string[]> {
  const rels = (await read($, entries)).map(e => relTo(racine, e.path)?.replace(/\\/g, '/') ?? '')
  return rels.filter(p => p !== '' && !/^(?:\.\.(?:\/|$)|\/|[A-Za-z]:)/.test(p))
}

/** « arrêté », ou « arrêté (budget) » quand le plafond du budget l'a arrêté. */
const stoppedText = (flow: Flow) => (flow.arret === 'budget' ? 'arrêté (budget)' : 'arrêté')

// ── Cache projet ─────────────────────────────────────────────────────────

/** L'état du cache (cache/flux.ts) et des papercuts (flux/papercuts-io.ts), tenu ici : il vit autant que ce module. */
const cacheEtat = creeCacheEtat()
const papercutsEtat = creePapercutsEtat()
/** Le coffre Obsidian (v3.9) : les index gardés en mémoire et le toast d'erreur déjà montré. */
const coffreEtat = creeCoffreEtat()

/** Les accès du cache au moteur : store.ts ne reçoit jamais `$`, que le moteur ne suit pas à travers un import (sinon tout le module est refusé). */
function ioOf($: $): Io {
  return {
    fs: {
      read: path => $.fs.read(path),
      write: (path, text) => $.fs.write(path, text),
      list: path => $.fs.list(path),
      exists: path => $.fs.exists(path),
      stat: path => $.fs.stat(path),
    },
    run: (argv, init) => $.process.run(argv, init),
    now: () => $.clock.now(),
    home: async () => (await $.env.get('USERPROFILE').catch(() => undefined)) || (await $.env.get('HOME').catch(() => undefined)) || undefined,
    repo: () => $.session.repo(),
    root: () => $.session.root(),
  }
}

/**
 * Le type et le modèle d'un agent prévu, à son lancement. Un vérificateur garde son type imposé ; un agent installé (type du
 * catalogue) prend le type exact de sa définition et, si elle déclare un modèle, revo-flow n'en impose pas (le modèle de l'appel
 * reste tel que reçu) ; les autres reçoivent le modèle du plan.
 */
function spawnType(a: FlowAgent): { subagentType?: string; model?: string } {
  if (isVerifier(a)) return { subagentType: VERIFIER_TYPE, model: MODELS[a.model].id }
  const def = trouveAgent(agentsInstalles, a.subagentType)
  if (!def) return { model: MODELS[a.model].id }
  return def.model ? { subagentType: def.type } : { subagentType: def.type, model: MODELS[a.model].id }
}

/** L'effort déclaré par la définition d'un agent installé : revo-flow ne le remplace pas par celui du plan. */
const ownEffort = (a: FlowAgent) => !isVerifier(a) && !!trouveAgent(agentsInstalles, a.subagentType)?.effort

/**
 * Les types du plan, avec l'option agents : general-purpose, Explore, le vérificateur ou un agent du catalogue (mis à sa casse
 * exacte) ; un autre type est refusé, avec la liste des types connus, pour que l'orchestrateur corrige. Sans l'option, libres.
 */
async function withKnownTypes($: $, plan: PlanInput): Promise<{ plan: PlanInput } | { error: string }> {
  if (!opts.agents) return { plan }
  // Le module a pu être rechargé depuis le lancement : le catalogue se relit.
  if (agentsInstalles.length === 0) agentsInstalles = await loadAgents($).catch(avale('agents.chargement', []))
  const base = (t: string) => BASE_TYPES.find(b => b.toLowerCase() === t.toLowerCase())
  const agents: PlanInput['agents'] = []
  for (const a of plan.agents) {
    const type = base(a.subagentType) ?? trouveAgent(agentsInstalles, a.subagentType)?.type
    if (!type) {
      const known = [...BASE_TYPES, ...agentsInstalles.map(d => d.type)].join(', ')
      return { error: `agent « ${a.name} » : type « ${a.subagentType} » inconnu. Types connus : ${known}.` }
    }
    agents.push({ ...a, subagentType: type })
  }
  return { plan: { ...plan, agents } }
}

/** Les accès du catalogue des agents installés : comme ioOf, agents/catalogue.ts ne reçoit jamais `$`. */
function catalogueIoOf($: $): CatalogueIo {
  const io = ioOf($)
  return { read: io.fs.read, list: io.fs.list, exists: io.fs.exists, home: io.home }
}

/**
 * Le catalogue des agents installés, relu à chaque flow (un agent ajouté entre deux flows est vu) ; option agents désactivée ou
 * erreur : vide. La racine est celle de la session, sinon celle du dépôt.
 */
async function loadAgents($: $): Promise<AgentDef[]> {
  if (!opts.agents) return []
  const root = (await $.session.root().catch(() => undefined)) || (await $.session.repo().catch(() => null))?.root
  return root ? catalogue(catalogueIoOf($), root).catch(avale('agents.catalogue', [])) : []
}

async function registerCacheTool($: $) {
  await $.tool.register({
    name: 'cache',
    description:
      "revo-flow : le cache du projet (graphe des fichiers et fiches de features). Une carte, pas la vérité : vérifie dans le code ce que tu affirmes ou modifies. Actions : chercher (requete : mots-clés → les features et fichiers pertinents, une ligne chacun) ; feature (feature : identifiant → la fiche : résumé, flux, points d'entrée, fichiers et rôles, pièges, fraîcheur) ; voisins (chemin relatif à la racine, profondeur 1 ou 2 → ce que le fichier utilise et qui l'utilise, à essayer avant un grep « qui utilise X ») ; diff (feature → le diff de ses fichiers modifiés depuis l'apprentissage, ou chemin → ce fichier seul) ; rafraichir (feature, fichiers = les chemins relus et toujours conformes à la fiche → leurs hash sont remis à jour, le reste de la fiche ne bouge pas) ; apprendre (feature, titre, alias, resume, flux, entrees, fichiers [{p, role}], pieges [{txt, p}], deps, corrections → enregistre ou complète la fiche, avec les chemins rejetés ; un champ absent garde sa valeur) ; oublier (feature → supprime la fiche) ; candidates (features repérées sans fiche, avec leur taille). projet : facultatif, nom ou chemin d'un autre projet (défaut : le projet courant).",
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['chercher', 'feature', 'voisins', 'diff', 'rafraichir', 'apprendre', 'oublier', 'candidates'] },
        projet: { type: 'string', description: 'Nom ou chemin du projet ; le projet courant par défaut' },
        requete: { type: 'string', description: 'chercher : mots-clés' },
        feature: { type: 'string', description: 'feature, diff, rafraichir, apprendre, oublier : identifiant court de la feature (ex. double-session)' },
        chemin: { type: 'string', description: 'voisins, diff : chemin du fichier, relatif à la racine du projet' },
        profondeur: { type: 'number', description: 'voisins : 1 (défaut) ou 2' },
        titre: { type: 'string' },
        alias: { type: 'array', items: { type: 'string' } },
        resume: { type: 'string', description: '600 caractères au plus' },
        flux: { type: 'array', items: { type: 'string' }, description: 'Les étapes, dans l’ordre' },
        entrees: { type: 'array', items: { type: 'string' }, description: 'Points d’entrée : routes, pages, mutations' },
        fichiers: {
          type: 'array',
          items: { type: 'object', properties: { p: { type: 'string' }, role: { type: 'string' } }, required: ['p'] },
          description: 'apprendre : les fichiers et leur rôle ; rafraichir : les fichiers relus ({p}), toujours conformes à la fiche',
        },
        pieges: {
          type: 'array',
          items: { type: 'object', properties: { txt: { type: 'string' }, p: { type: 'string' } }, required: ['txt'] },
        },
        deps: { type: 'array', items: { type: 'string' } },
        corrections: { type: 'array', items: { type: 'string' }, description: 'Ce que le cache disait de faux' },
      },
      required: ['action'],
    },
    isDeferred: false,
  })
}

/** L'agent de construction des fiches : Sonnet medium, en arrière-plan, lecture seule plus l'outil cache. */
async function registerIndexer($: $) {
  // Sans agent.register (API plus ancienne, refus d'un hook), le build retombe sur general-purpose.
  try {
    await $.agent.register({
      name: INDEXER,
      description: 'revo-flow : construit les fiches de features du cache d’un projet (lancé par /revo-flow cache build).',
      prompt: INDEXER_PROMPT,
      tools: ['Read', 'Grep', 'Glob', CACHE_TOOL],
      model: 'sonnet',
      effort: 'medium',
      background: true,
    })
    cacheEtat.hasIndexer = true
  } catch (err) {
    avale('cache.indexeur')(err)
    cacheEtat.hasIndexer = false
  }
}

// ── Vérification du flow (v2, docs/rd-v2/conception.md) ──────────────────

let gate: Gate | undefined
/** Ce que git voyait à la fin du flow (relevé au début de finishFlow, avant que la porte ne lance ses commandes) : les fichiers modifiés du rapport et de la note de flow. */
const gitFins = new Map<string, Promise<GitFlow>>()
/** Les sous-agents vérificateurs (revo-flow:verifier) : leur Bash est filtré, leur réponse donne les verdicts. */
const verifierAgents = new Set<string>()
/** Les vérificateurs lancés qui n'ont pas encore rendu leur réponse : tant qu'il y en a un, le flow ne se clôt pas. */
const pendingVerifiers = new Set<string>()
/** Les sous-agents testeurs en cours : tant qu'il y en a un, le hook d'édition se ferme en cas d'erreur. */
const testerAgents = new Set<string>()
/** La commande de vérification en cours, pour la ligne d'état : « revo-flow : typecheck… (≈ 45 s) ». */
let verifStatus: string | undefined
/** Les exécutions de vérification passent l'une après l'autre (agents et porte globale partagent la copie de travail). */
let verifQueue: Promise<unknown> = Promise.resolve()

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = verifQueue.then(fn, fn)
  verifQueue = p.catch(() => undefined)
  return p
}


/**
 * Les accès de la porte (hooks/verif/porte.ts, web-flux.ts, mobile-flux.ts) au moteur et à l'état de ce module, comme ioOf pour le
 * cache : ces modules ne reçoivent jamais `$`, que le moteur ne suit pas à travers un import.
 */
function porteCx($: $): PorteCx {
  return {
    run: (argv, init) => $.process.run(argv, init),
    spawn: init => $.process.spawn(init),
    git: (racine, args, stdin) => gitOut($, racine, args, stdin),
    fs: {
      read: path => $.fs.read(path),
      write: (path, text) => $.fs.write(path, text),
      exists: path => $.fs.exists(path),
      list: async dir => (await $.fs.list(dir)).map(e => e.name),
    },
    now: () => $.clock.now(),
    after: (ms, fn) => $.clock.after(ms, fn),
    avale,
    isWindows: () => isWindows($),
    home: () => ioOf($).home(),
    webLogin: async () => Boolean(await $.env.get('REVO_WEB_LOGIN').catch(() => undefined)),
    askHow: (question, options, fallback) => askHow($, question, options, fallback),
    toast: (message, o) => $.ui.toast(message, o),
    agents: () => $.agent.list(),
    agentFini: status => ENDED.has(status),
    openVerif: () => openVerif($),
    opts,
    gate: () => gate,
    setGate: g => {
      gate = g
    },
    statut: line => setVerifStatus($, line),
    finStatut: () => {
      if (verifStatus) {
        verifStatus = undefined
        statusLine = undefined
      }
    },
    effaceStatut: () => {
      verifStatus = undefined
    },
    serial,
    vue: change => update($, verifA, change),
    lireVue: () => read($, verifA),
    persiste: change => update($, verifFlowA, change),
    lirePersiste: () => read($, verifFlowA),
    flow: () => read($, flowA),
    entrees: () => read($, entries),
    graphe: cle => cacheEtat.graphCache.get(cle)?.graph,
    graphOf: (ref, opt) => graphOf(cacheIo($), ref, opt),
    saveVerif: (ref, change) => saveVerif(cacheIo($), ref, change),
    flowRef: () => cacheEtat.flowRef,
    setFlowRef: ref => {
      cacheEtat.flowRef = ref
    },
    resolveProject: () => resolveProject(ioOf($)),
    hasVerifier: () => hasVerifier,
    whoIs,
    verifierAgents,
    pendingVerifiers,
  }
}

/** La version de Claude Code (« 2.1.349 ») ; undefined si le moteur ne la donne pas. */
async function versionClaude($: $): Promise<string | undefined> {
  const v = await $.session.version().catch(() => undefined)
  return v?.base ?? v?.version
}

/** Le conseil de version (v3.18) a-t-il déjà été donné ? Une fois par session. */
let claudeConseille = false

/** Au lancement d'un flow : un toast si Claude Code est plus ancien que la version conseillée ; le flow part quand même. */
async function conseilleClaude($: $) {
  if (claudeConseille) return
  claudeConseille = true
  const conseil = conseilClaude(await versionClaude($))
  if (conseil) $.ui.toast(`revo-flow : Claude Code ${conseil}.`, { timeoutMs: 15_000 })
}

/** La version de revo-flow, lue dans .claude-plugin/plugin.json ; undefined si illisible. */
async function lireVersion($: $): Promise<string | undefined> {
  const manifest = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).then(t => (typeof t === 'string' ? t : undefined), () => undefined)
  return pluginVersion(manifest)
}

type FluxCx = ReturnType<typeof fluxCx>

/** Les sous-commandes qui lisent le projet courant : papercuts [clear], steward, bilan [n], gout [clear]. */
const SOUS_COMMANDES: { re: RegExp; nom: string; run: (cx: FluxCx, m: RegExpExecArray) => Promise<string> }[] = [
  { re: /^papercuts(?:\s+(clear))?$/, nom: 'papercuts', run: (cx, m) => papercutsCommand(cx, m[1] === 'clear') },
  { re: /^steward$/, nom: 'steward', run: cx => stewardCommand(cx) },
  { re: /^bilan(?:\s+(\d+))?$/, nom: 'bilan', run: (cx, m) => bilanCommand(cx, m[1]) },
  { re: /^go[uû]t(?:\s+(clear))?$/, nom: 'gout', run: (cx, m) => goutCommand(cx, m[1] === 'clear') },
]

/** Le texte d'une sous-commande de SOUS_COMMANDES, l'erreur dite en texte ; undefined si `word` n'en est pas une. */
async function sousCommande($: $, word: string): Promise<string | undefined> {
  for (const s of SOUS_COMMANDES) {
    const m = s.re.exec(word)
    if (!m) continue
    try {
      return await s.run(fluxCx($), m)
    } catch (err) {
      return `revo-flow ${s.nom} : ${errText(err)}`
    }
  }
  return undefined
}

/** Les graphes du cache : les accès de store.ts et l'état gardé ici. */
const cacheIo = ($: $) => ({ io: ioOf($), cache: cacheEtat, now: () => $.clock.now(), avale })

/**
 * Les accès des modules du flow (cache/flux.ts, cache/commande.ts, flux/*) au moteur et à l'état de ce module, en plus de ceux de la
 * porte : comme porteCx, ces modules ne reçoivent jamais `$`. Les atoms ne se lisent et ne s'écrivent qu'ici.
 */
function fluxCx($: $): PorteCx & CommandeCx & LivraisonCx & JournalCx & PapercutsCx & RepriseCx & CoffreCx & CoffreNoteCx & GoutCx & BilanCx {
  return {
    ...porteCx($),
    opts,
    io: ioOf($),
    cache: cacheEtat,
    papercuts: papercutsEtat,
    coffre: coffreEtat,
    store: { get: key => $.store.get(key), set: (key, value) => $.store.set(key, value), delete: key => $.store.delete(key), keys: () => $.store.keys() },
    home: () => ioOf($).home(),
    racineProjet: () => projectRoot($),
    etatGit: async flowId => (await gitFins.get(flowId)) ?? null,
    leadModel: async () => (await read($, leadA)).modelId,
    sessionModel: () => $.session.model(),
    lireFlowCache: () => read($, flowCacheA),
    majFlowCache: change => update($, flowCacheA, change),
    lireStats: () => read($, cacheStatsA),
    majStats: change => update($, cacheStatsA, change),
    ouvreCache: () => update($, cacheOpenA, () => true),
    majPapercuts: change => update($, papercutsA, change),
    version: () => lireVersion($),
    complete: init => $.model.complete(init),
    askOr: (question, options, fallback) => askOr($, question, options, fallback),
    notify: message => notify($, message),
    setFlow: change => setFlow($, change),
    setAgent: (key, change) => setAgent($, key, change),
    openPane: () => openPane($),
    lanceAgent: init => $.agent.spawn(init),
    registerCacheTool: () => registerCacheTool($).catch(avale('cache.outil')),
    watchAgents: () => watchAgents($),
    projectRoot: () => projectRoot($),
    project: async () => (await projectHeader($)).project,
    reprendre: snap => resumeFlow($, snap),
    arretePreuves: async flowId => {
      if (gate?.flowId === flowId) await stopProofs(porteCx($), gate)
    },
    scouts,
  }
}

/** La ligne d'état d'une commande de vérification (« revo-flow : typecheck… (≈ 45 s) ») : posée sous le prompt si elle change. */
function setVerifStatus($: $, line: string | undefined) {
  verifStatus = line
  if (verifStatus !== statusLine) {
    statusLine = verifStatus
    $.ui.status(verifStatus)
  }
}

const isWindows = async ($: $) => Boolean(await $.env.get('USERPROFILE').catch(() => undefined))

/** git dans la racine du projet, sans jamais lever : la sortie, ou '' en cas d'échec. */
async function gitOut($: $, racine: string, args: string[], stdin?: string): Promise<string> {
  try {
    const r = await $.process.run(['git', '-c', 'core.quotepath=false', ...args], { cwd: racine, timeoutMs: 15_000, ...(stdin !== undefined ? { stdin } : {}) })
    return r.exitCode === 0 ? r.stdout : ''
  } catch (err) {
    avale('process.git')(err)
    return ''
  }
}

/**
 * $.ui.ask avec la façon dont la réponse est venue : de l'utilisateur, du repli sans personne à qui demander (headless),
 * ou du repli dialogue fermé (Échap). Sert quand la réponse engage différemment (confirmé par l'utilisateur ou non).
 */
async function askHow(
  $: $,
  question: string,
  options: string[],
  fallback: { headless: string; dismissed: string },
): Promise<{ answer: string; how: 'utilisateur' | 'headless' | 'ferme' }> {
  try {
    return { answer: await $.ui.ask(question, { options, header: PLUGIN }), how: 'utilisateur' }
  } catch {
    const surfaces = await $.session.surfaces().catch(() => [])
    return surfaces.length === 0 ? { answer: fallback.headless, how: 'headless' } : { answer: fallback.dismissed, how: 'ferme' }
  }
}

/** Un fichier vient d'être modifié pendant le flow : une porte déjà lancée ne vaut plus, une base encore en cours non plus. */
function touchVerif(isWrite: boolean) {
  const g = gate
  if (!g) return
  g.seq++
  if (isWrite && g.baseEnCours) g.baseSalie = true
}

/** Les commandes rouges de la dernière porte du flow courant (« typecheck », « eslint ») ; vide si elle est verte ou absente. */
function redCommands(): string[] {
  const g = gate
  const r = g?.dernier
  if (!g || !r || isGreen(g, r)) return []
  return r.commandes.filter(c => c.etat === 'ko').map(c => c.id)
}

/** Les agents terminés que l'orchestrateur renvoie au travail par SendMessage : id → titre de la tâche de reprise, posée à leur réveil. */
const reworks = new Map<string, string>()

/** Un SendMessage de l'orchestrateur : s'il vise un agent du flow qui a fini (par son id ou son nom), sa tâche de reprise est notée. */
async function noteRework($: $, input: Record<string, unknown>) {
  const to = text(input.to)
  const flow = await read($, flowA)
  if (!to || !flow || flow.phase === 'done') return
  const a = flow.agents.find(x => (x.status === 'done' || x.status === 'failed') && (x.agentId === to || x.lastAgentId === to || x.name === to))
  const id = a?.agentId ?? a?.lastAgentId
  if (a && id) reworks.set(id, reworkTitle(text(input.message), redCommands()))
}

/** Le gel est-il actif (des tests gelés, ou un testeur au travail) ? Le .catch du hook d'édition refuse alors par prudence. */
const isGelActive = () => !!gate && (gate.gel.length > 0 || testerAgents.size > 0)

const GEL_ERROR = 'revo-flow : le contrôle des tests gelés a échoué ; modification refusée par prudence, réessaie.'

/** Les accès des images jointes (flux/images-io.ts) au moteur et au flow. */
function imagesCx($: $): ImagesCx {
  return {
    session: () => $.session.info(),
    taille: async chemin => (await $.fs.stat(chemin)).size,
    lis: (chemin, offset, length) => $.fs.read(chemin, { offset, length }),
    existe: chemin => $.fs.exists(chemin),
    copie: (de, vers) => $.fs.copy(de, vers),
    ecris: (chemin, base64) => $.fs.write(chemin, { base64 }),
    media: (id, offset) => $.prompt.media({ id, offset }),
    flow: () => read($, flowA),
    setFlow: change => setFlow($, change),
    avale,
  }
}

/** Les accès des garde-fous (flux/garde-io.ts) au moteur et à l'état de ce module ; le mode est celui de l'option au moment de l'appel. */
function gardeCx($: $): GardeCx {
  return {
    mode: opts.garde,
    flow: async () => (await read($, flowA)) ?? undefined,
    racine: () => projectRoot($),
    home: () => ioOf($).home(),
    scratchpadDir: async () => (await $.session.info()).scratchpadDir,
    noms: async dossier => (await $.fs.list(dossier)).map(x => x.name),
    toast: text => $.ui.toast(text),
    noter: d => setFlow($, f => ajouteGarde(f, d)),
    worktree: chemin => worktreePour(porteCx($), projectRoot($), chemin),
  }
}

// ── Tests moins longs (v3.16) ────────────────────────────────────────────

/**
 * La durée qu'un appel Bash de tests annonce au verrou : son timeout (10 min au plus), sinon 2 min, ou 10 min en arrière-plan. Le moteur
 * ne dit pas à un hook quand une commande de fond finit : elle garde le verrou jusqu'à cette durée (plus la marge).
 */
const BASH_DEFAUT_MS = 120_000
const BASH_MAX_MS = 600_000
const bashDuree = (timeout: unknown, arriere: boolean) =>
  typeof timeout === 'number' && timeout > 0 ? Math.min(timeout, BASH_MAX_MS) : arriere ? BASH_MAX_MS : BASH_DEFAUT_MS

/** Avant le verrou : le filtre Bash du vérificateur (une commande qu'il ne peut pas lancer n'attend jamais), puis le refus des tests larges. */
function refusAvantVerrou(flow: Flow | undefined, e: { tool: string; agentId?: string }, command: string, large: ReturnType<typeof commandeTests>): string | undefined {
  if (e.tool === 'Bash' && e.agentId && verifierAgents.has(e.agentId)) {
    const confirmees = confirmedCmds()
    if (!verifierBashAllowed(command, confirmees, gate?.ref.racine, gate?.worktree)) return refusVerificateur(confirmees, gate?.worktree)
  }
  return refusTests(large, testsCtx(flow, e.agentId))
}

/** Qui lance des tests, pour le refus des tests larges : un sous-agent implémenteur (ni vérificateur, ni éclaireur, ni Explore), et la porte est-elle active ? */
function testsCtx(flow: Flow | undefined, agentId: string | undefined): { sousAgent: boolean; porteActive: boolean } {
  if (!flow || !agentId) return { sousAgent: false, porteActive: false }
  const a = flow.agents.find(x => x.agentId === agentId)
  const lecture = verifierAgents.has(agentId) || scouts.has(agentId) || (!!a && (a.subagentType === 'Explore' || isVerifier(a)))
  return { sousAgent: !lecture, porteActive: !!gate && gate.flowId === flow.id && gate.mode !== 'off' }
}

/** Le nom du détenteur du verrou des tests : l'orchestrateur, l'agent du plan, un sous-agent hors plan, ou hors flow. */
const acteurTests = (flow: Flow | undefined, agentId: string | undefined) =>
  !flow ? 'une session hors flow' : !agentId ? 'l’orchestrateur' : `l’agent « ${flow.agents.find(a => a.agentId === agentId)?.name ?? 'sous-agent'} »`

/**
 * Les accès du verrou des tests (garde-tests.ts) : le fichier sous ~/.claude/revo-flow/tmp, la pause par un processus qui dort ; si le
 * processus échoue, $.clock.sleep par tranches qui tiennent dans le budget du hook (reste), puis plus de pause (refus immédiat).
 */
async function verrouIo($: $, signal?: AbortSignal, reste?: () => number): Promise<VerrouIo | undefined> {
  const home = await ioOf($).home()
  if (!home) return undefined
  const chemin = verrouChemin(home)
  const windows = await isWindows($)
  const etat: { sansProcessus?: boolean } = {}
  return {
    lire: () => $.fs.read(chemin).then(t => (typeof t === 'string' ? t : undefined), () => undefined),
    ecrire: t => $.fs.write(chemin, t),
    maintenant: () => $.clock.now(),
    pause: ms =>
      pauseAvecRepli(ms, {
        processus: async n => (await $.process.run(pauseArgv(n, windows), { timeoutMs: n + 15_000 })).exitCode === 0,
        dormir: n => $.clock.sleep(n, signal ? { signal } : undefined),
        ...(reste ? { reste } : {}),
        etat,
      }),
    chaque: (ms, fn) => {
      const t = $.clock.every(ms, fn)
      return () => t.cancel()
    },
    arrete: () => signal?.aborted === true,
  }
}

/** Les commandes confirmées du projet, telles que le vérificateur peut les lancer (argv et outil, pour ses variantes) : sans la commande crap ni les flags de couverture ('{sorties}'). */
const confirmedCmds = () => (gate ? withoutCrap(verifOfGraph(cacheEtat.graphCache.get(gate.ref.cle)?.graph.projet.verif, opts.crap)?.commandes ?? []) : [])

// ── Preuve web (v3, docs/rd-v2/execution.md §2) ──────────────────────────

/** Une capture affichée dans le panneau au plus à cette taille de texte base64 (Image accepte 2 Mio). */
const CAPTURE_MAX = 1_500_000

/** La dernière capture déjà lue (base64), pour ne lire qu'une fois le fichier de chaque capture. */
let shownCapture: { path: string; png: string | undefined } | undefined

/** La dernière capture de la preuve web ou mobile pour le panneau terminal (Image) : son .png.txt, lu une fois, ignoré au-delà de 1,5 Mo. */
async function lastCapture($: $, v: VerifView | null): Promise<ViewData['capture']> {
  const last = v?.mobile?.captures.at(-1) ?? v?.web?.captures.at(-1)
  if (!last) return undefined
  const path = last.endsWith('.txt') ? last : `${last}.txt`
  if (shownCapture?.path !== path) {
    let png: string | undefined
    try {
      const t = await $.fs.read(path)
      png = typeof t === 'string' && t.length > 0 && t.length <= CAPTURE_MAX ? t.trim() : undefined
    } catch {
      png = undefined
    }
    shownCapture = { path, png }
  }
  return shownCapture.png ? { png: shownCapture.png, nom: baseName(path).replace(/\.txt$/, '') } : undefined
}

/** Bouton « capture » du panneau : ouvre la dernière capture (le .png, sinon son .txt), comme le rapport. */
async function openCapture($: $) {
  const v = await read($, verifA)
  const last = v?.mobile?.captures.at(-1) ?? v?.web?.captures.at(-1)
  if (last) await openFile($, last, 'la capture')
}

// ── Fenêtre latérale ─────────────────────────────────────────────────────

async function isPaneShown($: $) {
  return (await $.ui.panes()).some(p => p.id === PANE && p.isPlaced)
}

const openPane = ($: $) => $.ui.open({ id: PANE, title: 'revo-flow', columns: 56 })

async function viewData($: $): Promise<ViewData> {
  const verif = await read($, verifA)
  const capture = await lastCapture($, verif)
  return {
    flow: await read($, flowA),
    lead: await read($, leadA),
    busy: await read($, isBusy),
    entries: await read($, entries),
    tokens: await read($, tokens),
    session: await read($, sessionUsage),
    limits: await read($, limits),
    now: await $.clock.now(),
    lastTurn: await read($, lastTurnA),
    context: await read($, contextA),
    sessionCostUsd: await read($, sessionCostA),
    cache: await read($, cacheStatsA),
    cacheOpen: await read($, cacheOpenA),
    verif,
    ...(capture ? { capture } : {}),
    ...(await papercutsView($)),
  }
}

/** Le compte des papercuts pour le panneau (v3.7) : ce flow, et le projet ; rien avec l'option à off. */
async function papercutsView($: $): Promise<Pick<ViewData, 'papercuts'>> {
  const p = opts.papercuts ? await read($, papercutsA) : null
  return p ? { papercuts: p } : {}
}

/** Les boutons du panneau. */
function paneActions($: $): PaneActions {
  return {
    clear: () => update($, entries, () => []),
    stopAll: () => confirmStop($),
    stopAgent: key => confirmStop($, key),
    retryAgent: key => retryAgent($, key),
    approvePlan: () => approvePlan($),
    cancelPlan: () => cancelPlan($),
    openPlan: () => openPlan($),
    openRapport: () => openRapport($),
    toggleCache: () => update($, cacheOpenA, v => !v),
    openVerif: () => openVerif($),
    rerunVerif: () => rerunVerif($),
    openCapture: () => openCapture($),
  }
}

/** La fenêtre de contexte telle que la barre d'état la lit ; rien tant qu'aucune réponse ne l'a mesurée. */
function contextOf(c: SessionContextUsage): Context | null {
  if (c.tokens === undefined) return null
  return { percent: c.percent ?? Math.round((c.tokens / c.window) * 100), tokens: c.tokens, window: c.window }
}

const ENDED = new Set(['completed', 'failed', 'killed'])
/**
 * Tenu par Claude Code sans tourner : waiting (un travail de fond à lui, qui peut le réveiller) ou idle. Après la fin
 * de son tour, son rapport est rendu : il a fini pour le flow (rouvert par turn.start s'il se réveille).
 */
const HELD = new Set(['waiting', 'idle'])

/** Comment finit le tour d'un agent : fini, en échec, ou en attente d'un autre agent. */
type Outcome = 'done' | 'failed' | 'blocked'

/**
 * Un agent a fini : ses tâches sont closes, son heure de fin notée. blocked : il attend un autre agent ; sa tâche
 * en cours repart en attente et il quitte son lancement (agentId, claimed) pour pouvoir être relancé.
 * Seul un agent encore « running » est clos (deux vérifications simultanées ne le closent qu'une fois) : renvoie
 * vrai s'il l'a été. isQuiet : sans les suites (relance de qui l'attendait, messages à l'orchestrateur).
 */
async function endAgent($: $, key: string, outcome: Outcome, isQuiet = false): Promise<boolean> {
  const now = await $.clock.now()
  let isEnded = false as boolean
  await setAgent($, key, x => {
    if (x.status !== 'running') return x
    isEnded = true
    if (outcome === 'blocked') {
      const { agentId: _id, ...rest } = x
      return { ...rest, ...(x.agentId ? { lastAgentId: x.agentId } : {}), status: 'blocked', isDoing: false, endedAt: now, tasks: pauseTasks(x.tasks) }
    }
    const { waitingFor: _w, ...rest } = x
    return { ...rest, status: outcome, isDoing: false, endedAt: now, tasks: finishTasks(x.tasks, outcome === 'failed') }
  })
  if (!isEnded) return false
  if (outcome === 'blocked') claimed.delete(key)
  if (!isQuiet) await afterEnd($, key, outcome)
  return true
}

/**
 * Les suites de la fin d'un agent. Fini : ceux qui l'attendaient sont relancés. En échec : ceux qui l'attendaient
 * sont signalés à l'orchestrateur. En attente : relancé tout de suite si l'agent attendu a déjà fini, signalé à
 * l'orchestrateur s'il a échoué, n'est pas du plan ou l'attend lui-même ; sinon il patiente.
 */
async function afterEnd($: $, key: string, outcome: Outcome) {
  const flow = await read($, flowA)
  const a = flow?.agents.find(x => x.key === key)
  if (!flow || !a) return
  const dependents = flow.agents.filter(x => x.status === 'blocked' && x.waitingFor?.key === key)
  if (a.agentId ?? a.lastAgentId) testerAgents.delete((a.agentId ?? a.lastAgentId)!)
  // Le testeur a fini : ses tests sont gelés avant que quiconque reprenne (§8).
  if (outcome === 'done' && isTester(a)) await freezeTester(porteCx($), a).catch(avale('gel.testeur'))
  if (outcome === 'done') {
    for (const x of dependents) await relaunch($, x.key, `« ${a.name} » a fini, « ${x.name} » l’attendait :`)
    announceReady($, flow, a)
    return
  }
  if (outcome === 'failed') {
    for (const x of dependents) blockedNote($, x, 'en échec')
    return
  }
  const target = a.waitingFor?.key ? flow.agents.find(x => x.key === a.waitingFor?.key) : undefined
  $.ui.toast(`revo-flow : « ${a.name} » attend « ${target?.name ?? a.waitingFor?.name ?? 'un autre agent'} »`)
  if (!target) return blockedNote($, a, 'hors plan')
  if (target.status === 'done') return relaunch($, key, `« ${target.name} » a déjà fini, « ${a.name} » l’attendait :`)
  if (target.status === 'failed') return blockedNote($, a, 'en échec')
  if (target.status === 'blocked' && waitsFor(flow, target.key, key)) return blockedNote($, a, 'attente croisée')
}

/**
 * La fin de `a` rend prêts les agents pas encore lancés dont tous les « apres » ont fini (v3.6) : l'orchestrateur est prévenu de les
 * lancer, en un message, comme pour un agent en attente relancé. `flow` est lu avant les relances : un agent en attente de `a` (blocked)
 * n'y est pas prêt, sa relance a déjà son message.
 */
function announceReady($: $, flow: Flow, a: FlowAgent) {
  // Le vérificateur devient prêt et le plan parle de preuve mobile (v3.15) : la question de lancement part maintenant, le build pendant la porte.
  mobilePrecoce(porteCx($), flow)
  const ready = readyAgents(flow).filter(x => agentDeps(flow.agents, x).includes(a.key))
  if (!ready.length) return
  void $.prompt.submit({ text: readyText(a, ready), asUser: true }).catch(avale('prompt.relance'))
}

/** Un agent lancé alors qu'un agent dont il dépend a échoué (v3.6) : un toast, et l'avertissement ajouté à sa consigne ('' sinon). */
function orderNote($: $, flow: Flow, a: FlowAgent): string {
  const note = failedDepsNote(failedDeps(flow, a))
  if (!note) return ''
  $.ui.toast(`revo-flow : « ${a.name} » part alors qu’un agent qu’il devait attendre a échoué`)
  return `\n\n${note}`
}

/** La racine du projet du flow : celle de la porte, du cache, sinon du dépôt de la session ; undefined hors dépôt. */
async function projectRoot($: $): Promise<string | undefined> {
  return gate?.ref.racine ?? cacheEtat.flowRef?.racine ?? (await $.session.repo().catch(() => null))?.root
}

/**
 * Un agent modifie un fichier hors des « fichiers » que le plan lui a donnés (v3.6) : un toast, une fois par agent et par fichier, et le
 * fichier gardé sur l'agent (horsPlan) pour le rapport. Rien pour un agent sans fichiers déclarés, ni pour un fichier hors du dépôt.
 */
async function noteScope($: $, key: string, path: string) {
  const a = (await read($, flowA))?.agents.find(x => x.key === key)
  const root = a?.files?.length ? await projectRoot($) : undefined
  const rel = root ? relTo(root, path) : undefined
  if (!a || !rel || a.horsPlan?.includes(rel) || !outOfScope(a, [rel]).length) return
  await setAgent($, key, x => ({ ...x, horsPlan: [...(x.horsPlan ?? []), rel] }))
  $.ui.toast(`revo-flow : « ${a.name} » modifie ${rel}, hors des fichiers que le plan lui donne`)
}

/** `from` attend-il `key`, directement ou par une chaîne d'agents en attente (A attend B qui attend C qui attend A) ? */
function waitsFor(flow: Flow, from: string, key: string): boolean {
  const seen = new Set<string>()
  let cur = flow.agents.find(x => x.key === from)
  while (cur && cur.status === 'blocked' && cur.waitingFor?.key && !seen.has(cur.key)) {
    if (cur.waitingFor.key === key) return true
    seen.add(cur.key)
    cur = flow.agents.find(x => x.key === cur!.waitingFor?.key)
  }
  return false
}

/** Personne ne viendra relancer cet agent en attente : l'orchestrateur est prévenu et décide. */
function blockedNote($: $, a: FlowAgent, why: 'en échec' | 'hors plan' | 'attente croisée') {
  const name = a.waitingFor?.name ?? 'un autre agent'
  const left = remainingTasks(a)
    .map(t => t.title)
    .join(' ; ')
  const todo =
    why === 'en échec'
      ? `Relance « ${name} » puis « ${a.name} », ou « ${a.name} » avec d’autres consignes`
      : why === 'hors plan'
        ? `« ${name} » n’est pas un agent du plan : relance « ${a.name} » avec ce qui lui manque`
        : `Ils s’attendent en boucle : relance l’un d’eux avec d’autres consignes`
  void $.prompt
    .submit({
      text: `revo-flow : l’agent « ${a.name} » attend « ${name} » (${why}) ; reste : ${left}. ${todo}, avec l’outil Agent (description = son nom exact)${a.lastAgentId ? `, ou avec SendMessage (to: "${a.lastAgentId}") pour « ${a.name} », qui garde alors son contexte` : ''}.`,
      asUser: true,
    })
    .catch(avale('prompt.relance'))
}

/**
 * Tous les agents ont fini pendant l'exécution : l'orchestrateur passe à la vérification, et la porte globale part aussitôt en
 * fond, pendant qu'il lit les réponses (§2 étape 8) ; souvent prête quand il conclut.
 */
async function toReview($: $) {
  let isReview = false as boolean
  await setFlow($, f => {
    if (f.phase !== 'running' || !allFinished(f)) return f
    isReview = true
    return { ...f, phase: 'review' }
  })
  if (isReview && gate && gate.mode !== 'off') void ensureGate(porteCx($)).catch(avale('porte.garde'))
}

/**
 * L'état réel des sous-agents, lu auprès de Claude Code : la fin d'un tour ne veut pas dire que l'agent a fini
 * (un agent en arrière-plan termine des tours et continue). completed, failed ou killed le terminent, et aussi
 * waiting ou idle une fois son tour fini (sinon un agent qui attend son propre travail de fond reste « actif »).
 */
async function syncAgents($: $) {
  await syncBuilders(fluxCx($)).catch(avale('cache.indexeurs'))
  const flow = await read($, flowA)
  const running = flow?.agents.filter(a => a.agentId && a.status === 'running') ?? []
  if (running.length === 0) return
  const list = await $.agent.list()
  for (const a of running) {
    const info = list.find(x => x.id === a.agentId)
    // Sorti de la liste : on ne le tient pour fini que si son dernier tour s'est terminé.
    const isEnded = info ? ENDED.has(info.status) || (HELD.has(info.status) && a.hasEndedTurn === true) : a.hasEndedTurn === true
    if (!isEnded) continue
    // L'état à jour (une attente a pu être signalée pendant la lecture de la liste).
    const cur = (await read($, flowA))?.agents.find(x => x.key === a.key) ?? a
    const isFailed = (info !== undefined && (info.status === 'failed' || info.status === 'killed')) || cur.tasks.some(t => t.status === 'failed')
    // Un agent qui a signalé une attente et n'a pas fini ses tâches attend : ni fini, ni en échec.
    const outcome: Outcome = isFailed ? 'failed' : cur.waitingFor && remainingTasks(cur).length > 0 ? 'blocked' : 'done'
    if (!(await endAgent($, a.key, outcome))) continue
    if (outcome === 'failed') await notify($, `agent « ${a.name} » en échec`)
  }
  await toReview($)
}

// ── Arrêt, relance et validation du plan ─────────────────────────────────

/** Arrête un sous-agent en cours avec TaskStop, comme le modèle le ferait, et le marque en échec. isQuiet : voir endAgent. */
async function stopAgent($: $, key: string, isQuiet = false) {
  const a = (await read($, flowA))?.agents.find(x => x.key === key)
  if (!a || a.status !== 'running') return
  if (a.agentId) {
    try {
      await $.tool.call({ tool: 'TaskStop', task_id: a.agentId })
    } catch {
      // déjà fini, ou plus connu de Claude Code : on le marque quand même
    }
  }
  await endAgent($, key, 'failed', isQuiet)
  await toReview($)
}

/**
 * Arrête tous les agents en cours, sans suites (personne n'est relancé pour un agent arrêté), puis interrompt le tour
 * de l'orchestrateur s'il tourne. Le flow est marqué arrêté : sa fin ne vaut ni conclusion ni fiche apprise.
 */
async function stopAll($: $) {
  await setFlow($, f => ({ ...f, isStopped: true }))
  for (const a of (await read($, flowA))?.agents ?? []) if (a.status === 'running') await stopAgent($, a.key, true)
  await stopProofs(porteCx($), gate)
  const turnId = leadTurnId
  leadTurnId = undefined
  if (turnId) {
    stoppedTurns.add(turnId)
    await $.turn.abort({ turnId }).catch(avale('tour.abandon'))
  }
}

/** Boutons « Arrêter » et « Tout arrêter » du panneau : rien ne s'arrête sans confirmation (Échap : rien). */
async function confirmStop($: $, key?: string) {
  const flow = await read($, flowA)
  const running = flow?.agents.filter(a => a.status === 'running' && (key === undefined || a.key === key)) ?? []
  if (key !== undefined && running.length === 0) return
  const spent = flow ? (await read($, leadA)).costUsd + flow.agents.reduce((n, a) => n + a.costUsd, 0) : 0
  const what = key !== undefined ? `l’agent « ${running[0]!.name} »` : running.length ? `${running.length} agent${running.length > 1 ? 's' : ''} et l’orchestrateur` : 'l’orchestrateur'
  const answer = await askOr($, `Arrêter ${what} ? (${euros(spent)} déjà dépensés)`, ['Arrêter', 'Continuer'], { headless: 'Arrêter', dismissed: 'Continuer' })
  if (answer !== 'Arrêter') return
  if (key !== undefined) await stopAgent($, key)
  else await stopAll($)
}

/** Bouton « Relancer » (agent en échec ou en attente) : un agent encore actif est d'abord arrêté, sans suites. */
async function retryAgent($: $, key: string) {
  const a = (await read($, flowA))?.agents.find(x => x.key === key)
  if (!a) return
  if (a.status === 'running') await stopAgent($, key, true)
  await relaunch($, key)
}

/**
 * Réarme un agent et demande sa relance : il redevient « en attente de lancement » (nouvelle tentative), ses tâches
 * non faites repartent de zéro, son attente est levée, et l'orchestrateur reçoit la consigne de le relancer avec
 * l'outil Agent. `why` précède la consigne : pourquoi on le relance. isQuiet : la consigne est rendue au lieu d'être envoyée
 * (la reprise après redémarrage les envoie toutes en un message).
 */
async function relaunch($: $, key: string, why = '', isQuiet = false): Promise<string | undefined> {
  const a = (await read($, flowA))?.agents.find(x => x.key === key)
  if (!a) return undefined
  claimed.delete(key)
  const tasks = a.tasks.map(t => (t.status === 'completed' ? t : { ...t, status: 'pending' as const }))
  const resumeId = a.agentId ?? a.lastAgentId
  await setAgent($, key, ({ agentId: _id, startedAt: _start, endedAt: _end, waitingFor: _w, ...x }) => ({
    ...x,
    ...(resumeId ? { lastAgentId: resumeId } : {}),
    status: 'waiting',
    attempts: (x.attempts ?? 1) + 1,
    tasks,
    isDoing: false,
    hasReported: false,
    hasEndedTurn: false,
  }))
  // Le flow n'est plus fini : il repart en exécution.
  await setFlow($, ({ endedAt: _end, ...f }) => ({ ...f, phase: f.phase === 'review' || f.phase === 'done' ? 'running' : f.phase }))
  const left = remainingTasks({ ...a, tasks })
    .map(t => t.title)
    .join(' ; ')
  // Avec l'id de son dernier lancement, SendMessage le reprend avec tout son contexte : rien à relire.
  const how = resumeId
    ? `reprends l’agent « ${a.name} » avec SendMessage (to: "${resumeId}") pour qu’il garde son contexte, ou relance-le avec l’outil Agent (description = son nom exact),`
    : `relance l’agent « ${a.name} » avec l’outil Agent (description = son nom exact)`
  const line = `${why ? `${why} ` : ''}${how} pour ses tâches restantes : ${left}`
  if (isQuiet) return line
  void $.prompt
    .submit({
      text: `revo-flow : ${line}`,
      asUser: true,
    })
    .catch(avale('prompt.relance'))
  return undefined
}

// ── Reprise après redémarrage ────────────────────────────────────────────

/**
 * Reprendre : le flow, l'orchestrateur, les fichiers, la vérification et le cache reviennent dans l'état partagé ; tout agent non
 * terminé est à relancer (resumedFlow, jamais actif). L'orchestrateur reçoit en un message son rôle, l'état du flow et la consigne
 * de relancer chaque agent sur ses tâches restantes (relaunch, comme après une attente) ; le panneau se rouvre.
 */
async function resumeFlow($: $, snap: FlowSnapshot) {
  const flow = resumedFlow(snap.flow)
  claimed.clear()
  Object.assign(cacheEtat.learned, { flowId: flow.id, features: [] })
  await update($, flowA, () => flow)
  await update($, leadA, () => ({ ...snap.lead, isDoing: false }))
  await update($, entries, () => snap.entries)
  await update($, flowCacheA, () => snap.flowCache ?? null)
  await update($, verifA, () => snap.verif ?? null)
  await update($, verifFlowA, () => snap.verifFlow ?? null)
  await saveFlow($).catch(avale('flow.sauvegarde'))
  await registerTools($)
  if (opts.cache) await registerCacheTool($).catch(avale('cache.outil'))
  await restoreVerif(porteCx($)).catch(avale('porte.restauration'))
  agentsInstalles = await loadAgents($).catch(avale('agents.chargement', []))
  watchAgents($)
  try {
    if (!flow.isPaneClosed && !(await isPaneShown($))) await openPane($)
  } catch {
    // le panneau ne doit jamais bloquer la reprise
  }
  const todo = await repriseConsignes(snap, flow, key => relaunch($, key, '', true))
  const recap = flowRecap((await read($, flowA)) ?? flow, opts.cache ? cacheRecap({ cache: cacheEtat, opts }, await read($, flowCacheA)) : false, opts.verif !== 'off').replace(
    '(rappel après compaction)',
    '(reprise après redémarrage)',
  )
  const text = [`revo-flow : reprise du flow « ${flow.title} » après un redémarrage de Claude Code.`, ...todo, '', recap].join('\n')
  void $.prompt.submit({ text, asUser: true }).catch(avale('prompt.relance'))
}

const CANCELLED =
  'revo-flow : plan annulé par l’utilisateur. Demande-lui ce qu’il faut changer, puis propose un nouveau plan avec l’outil plan.'

/** Le plan est refusé : retour à la planification, sans agents ni budget (le prochain plan aura le sien). */
async function resetPlan($: $) {
  claimed.clear()
  await setFlow($, ({ budget: _b, ...f }) => ({ ...f, phase: 'planning', agents: [], isApproved: false }))
}

/** Bouton « Lancer » : répond au dialogue en attente, sinon valide le plan posé. */
async function approvePlan($: $) {
  if (pendingDecision) return pendingDecision({ isLaunched: true })
  await setFlow($, f => (f.phase === 'dispatch' ? { ...f, isApproved: true } : f))
}

/** Bouton « Annuler » : répond au dialogue en attente, sinon renvoie le plan (pas encore lancé) à la planification. */
async function cancelPlan($: $) {
  if (pendingDecision) return pendingDecision({ isLaunched: false })
  const flow = await read($, flowA)
  if (!flow || flow.phase !== 'dispatch' || flow.agents.some(a => a.agentId)) return
  await resetPlan($)
  void $.prompt.submit({ text: CANCELLED, asUser: true }).catch(avale('prompt.relance'))
}

/**
 * Demande à l'utilisateur de valider le plan. Le dialogue ou un bouton du panneau répond, le premier des deux.
 * Sans personne à qui demander (-p), le plan part : la validation ne doit jamais bloquer le flow. Dialogue fermé
 * (Échap) : annulé, aucun agent ne part sans accord. Un texte libre (« Other ») vaut refus, transmis au modèle.
 */
function decide($: $, plan: PlanInput, budget?: string, leger = false): Promise<Decision> {
  return new Promise(resolve => {
    let isSettled = false
    const settle = (d: Decision) => {
      if (isSettled) return
      isSettled = true
      if (pendingDecision === settle) pendingDecision = undefined
      if (pendingPreview?.question === question) pendingPreview = undefined
      resolve(d)
    }
    const question = planQuestion(plan, budget, leger)
    pendingDecision = settle
    pendingPreview = { question, markdown: planMarkdown(plan) }
    void askOr($, question, ['Lancer', 'Annuler'], { headless: 'Lancer', dismissed: 'Annuler' }).then(answer =>
      settle(answer === 'Lancer' ? { isLaunched: true } : answer === 'Annuler' ? { isLaunched: false } : { isLaunched: false, note: answer }),
    )
  })
}

/** Change le budget du flow en cours (s'il en a un) ; `sansPlafond` retire le plafond (« Laisser finir »). */
function setBudget($: $, patch: Partial<FlowBudget>, sansPlafond = false) {
  return setFlow($, f => {
    if (!f.budget) return f
    const { plafond: _p, ...rest } = f.budget
    return { ...f, budget: sansPlafond ? { ...rest, ...patch } : { ...f.budget, ...patch } }
  })
}

/**
 * Les signaux du budget déjà donnés dans ce chargement (« flow|alerte|plafond », « flow|question|plafond »), réservés avant tout await :
 * deux requêtes simultanées (agents en parallèle) n'en donnent qu'un, et la question n'est jamais ouverte deux fois.
 */
const budgetSignals = new Set<string>()
const claimBudget = (key: string) => !budgetSignals.has(key) && !!budgetSignals.add(key)

/**
 * Le budget après chaque requête (v3.6, turn.step) : à 80 % du plafond, un toast ; à 100 %, la question (Arrêter, +50 %, Laisser finir),
 * posée en fond. Chacun une fois par plafond : gardé dans le flow (survit au rechargement et à la reprise) et réservé en mémoire.
 */
async function checkBudget($: $) {
  const flow = await read($, flowA)
  const b = flow?.budget
  if (!flow || !b || flow.phase === 'done' || flow.isStopped) return
  const spent = flowCost(flow, await read($, leadA))
  const action = budgetAction(b, spent)
  const plafond = b.plafond
  if (!action || plafond === undefined || !claimBudget(`${flow.id}|${action}|${plafond}`)) return
  if (action === 'alerte') return alertBudget($, spent, plafond)
  await setBudget($, { question: plafond, atteint: true })
  void askBudget($, spent, plafond).catch(avale('budget.question'))
}

/** L'alerte à 80 % du plafond : notée dans le flow, et un toast. */
async function alertBudget($: $, spent: number, plafond: number) {
  await setBudget($, { alerte: plafond })
  $.ui.toast(`revo-flow : ${budgetAlert(spent, plafond)}`, { timeoutMs: 10_000 })
}

/**
 * La question du plafond atteint : Arrêter (ce que fait Tout arrêter, sans redemander ; le flow est journalisé arrêté, motif budget),
 * +50 % (le plafond est relevé), Laisser finir (plus de plafond). Sans personne : arrêter ; dialogue fermé ou réponse libre : laisser
 * finir (jamais un flow tué sur une touche Échap). Rien si le flow a fini ou changé entre-temps.
 */
async function askBudget($: $, spent: number, plafond: number) {
  const id = (await read($, flowA))?.id
  const { answer } = await askHow($, budgetQuestion(spent, plafond), [...BUDGET_CHOIX], { headless: BUDGET_CHOIX[0], dismissed: BUDGET_CHOIX[2] })
  const flow = await read($, flowA)
  if (!flow || flow.id !== id || flow.phase === 'done' || flow.isStopped) return
  if (answer === BUDGET_CHOIX[0]) return stopForBudget($)
  if (answer === BUDGET_CHOIX[1]) return setBudget($, { plafond: raise(plafond) })
  return setBudget($, {}, true)
}

/** Arrêter sur le plafond du budget : le flow est marqué arrêté par le budget, puis tout s'arrête comme avec « Tout arrêter ». */
async function stopForBudget($: $) {
  const isLeadTurn = leadTurnId !== undefined
  await setFlow($, f => ({ ...f, arret: 'budget' }))
  $.ui.toast('revo-flow : plafond du budget atteint, flow arrêté')
  await stopAll($)
  // Sans tour de l'orchestrateur à interrompre, aucune fin de tour ne clôturera le flow : il est clos ici, et journalisé.
  if (!isLeadTurn) await finishFlow($)
}

/** Bouton « rapport.md » : ouvre le rapport de fin de flow, comme plan.md. */
async function openRapport($: $) {
  const file = (await read($, flowA))?.rapportFile
  if (file) await openFile($, file, 'le rapport')
}

/** Bouton « plan.md » : ouvre le fichier du plan dans l'application par défaut du système ; sinon, un toast donne son chemin. */
async function openPlan($: $) {
  const file = (await read($, flowA))?.planFile
  if (file) await openFile($, file, 'le plan')
}

/** Bouton « Détail » de la vérification : la sortie complète de la dernière commande rouge, comme plan.md. */
async function openVerif($: $) {
  const file = (await read($, verifA))?.detail
  if (file) await openFile($, file, 'la sortie complète')
}

/** Ouvre un fichier dans l'application par défaut du système (cmd /c start sous Windows) ; sinon, un toast donne son chemin. */
async function openFile($: $, file: string, what: string) {
  const tries = (await isWindows($)) ? [['cmd', '/c', 'start', '', file.replace(/\//g, '\\')]] : [['open', file], ['xdg-open', file]]
  for (const argv of tries) {
    const r = await $.process.run(argv, { timeoutMs: 5000 }).catch(() => undefined)
    if (r?.exitCode === 0) return
  }
  $.ui.toast(`revo-flow : ${what} est dans ${file}`)
}

/** Bouton « Relancer » de la vérification : une nouvelle porte sur l'état actuel du flow, en fond. */
async function rerunVerif($: $) {
  const flow = await read($, flowA)
  if (!gate || !flow || flow.id !== gate.flowId || gate.mode === 'off') return
  void ensureGate(porteCx($), true).catch(avale('porte.garde'))
}

function statusText(flow: Flow | null) {
  if (!flow) return 'revo-flow : aucun flow en cours. Lance /revo-flow <ta demande>.'
  const head = `revo-flow · ${flow.title} — ${flow.phase === 'planning' ? 'planification' : flow.phase === 'done' ? 'terminé' : `${flowPercent(flow)} %`}`
  const rows = flow.agents.map(a => {
    const p = progress(a.tasks, a.status, a.status === 'running')
    const state = a.status === 'blocked' ? `en attente de « ${a.waitingFor?.name ?? '?'} »` : a.status
    return `  ${a.name} (${MODELS[a.model].label} · ${a.effort}) ${p.count}${p.label ? ` — ${p.label}` : ''} [${state}]`
  })
  return [head, ...rows].join('\n')
}

function readOptions(o: PluginOptions) {
  opts.validerPlan = o.validerPlan !== false
  opts.conflits = o.conflits === 'refuser' ? 'refuser' : 'avertir'
  opts.notifier = o.notifier !== false
  opts.cache = o.cache !== false
  // La porte de vérification (v2) : bloquer par défaut ; observer la fait tourner sans jamais bloquer ; off la retire.
  opts.verif = o.verif === 'observer' || o.verif === 'off' ? o.verif : 'bloquer'
  // Le score CRAP (v2.1) dans la porte : actif par défaut ; il bloque selon le mode verif.
  opts.crap = o.crap !== false
  // Les agents installés (v2.2) proposés à l'orchestrateur : actifs par défaut.
  opts.agents = (o as { agents?: unknown }).agents !== false
  // La preuve web (v3) : l'extension Claude in Chrome par défaut ; devtools ajoute le serveur MCP Chrome DevTools au vérificateur.
  const web = (o as { web?: unknown }).web
  opts.web = web === 'devtools' || web === 'off' ? web : 'extension'
  // La preuve mobile (v3.1) : l'outil mobile de revo-flow par défaut ; mcp ajoute le serveur mobile-mcp au vérificateur.
  const mobile = (o as { mobile?: unknown }).mobile
  opts.mobile = mobile === 'mcp' || mobile === 'off' ? mobile : 'appareil'
  // La garde anti-merge (v3.3) : active par défaut.
  opts.gardeMerge = (o as { gardeMerge?: unknown }).gardeMerge !== false
  // Les garde-fous du flow (v3.10) : secrets, commandes destructives, écritures hors du dépôt ; avertir par défaut.
  opts.garde = gardeOption((o as { garde?: unknown }).garde)
  // La livraison (v3.4) : la PR proposée en fin de flow vérifié, active par défaut.
  opts.livraison = (o as { livraison?: unknown }).livraison !== false
  // La revue d'architecture (v3.2) : obligatoire par défaut, à chaque flow vérifié.
  opts.architecture = (o as { architecture?: unknown }).architecture !== false
  // Le mode léger : actif par défaut ; à false, chaque flow vérifié garde la revue d'architecture.
  opts.leger = (o as { leger?: unknown }).leger !== false
  // Le budget par flow (v3.6) : auto par défaut (2 × l'estimation du plan), off, ou un plafond en euros.
  opts.budget = budgetOption((o as { budget?: unknown }).budget)
  // Les papercuts et l'alerte d'agent bloqué (v3.7) : actifs par défaut.
  opts.papercuts = (o as { papercuts?: unknown }).papercuts !== false
  // Le coffre Obsidian (v3.9) : vide par défaut, donc éteint.
  opts.coffre = coffreOptions(o as Record<string, unknown>)
}

/**
 * /revo-flow doctor : ce que le mod a détecté sur le projet courant. Lecture seule : le graphe est lu (ou construit en mémoire, jamais écrit),
 * les commandes de la porte sont celles confirmées ou, sinon, détectées maintenant ; aucune n'est lancée (seuls `flutter --version`, si .fvm existe,
 * et la liste des appareils (flutter devices, adb devices, simctl) sur une app mobile le sont).
 */
async function doctorCommand($: $): Promise<string> {
  // Les erreurs avalées jusqu'ici, au moment d'écrire le texte.
  const rendre = (input: DoctorInput) => doctorText({ ...input, erreurs: erreursDoctor(erreursAvalees), erreursTotal: erreursAvalees.length })
  const ref = await resolveProject(ioOf($)).catch(avale('doctor.projet'))
  const agents = await loadAgents($).catch(avale('agents.chargement', []))
  // Le nom de la variable est écrit en clair : $.env.get n'accepte qu'un littéral (c'est CODE_MODE_ENV de doctor.ts).
  const codeMode = isCodeMode(await $.env.get('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE').catch(() => undefined))
  // Le coffre (v3.9) : l'état de chaque coffre, tiré de l'index en mémoire ; [] sans coffre, sans disque.
  const coffre = { ...opts.coffre, etats: await coffreDoctor(fluxCx($)).catch(avale('doctor.coffre', [])) }
  // Le hook Stop sauté par un autre plugin (v3.10) : la rubrique Porte de fin.
  const stopSaute = readStopSaute(await $.store.get(STOP_SAUTE_KEY).catch(() => undefined))
  const common = { mode: opts.verif, crap: opts.crap, cache: opts.cache, agentsActif: opts.agents, agents, codeMode, coffre, stopSaute, claude: await versionClaude($) }
  if (!ref) return rendre({ ...common, manifestes: [], commandes: [], confirmation: 'a-confirmer', stats: null, journal: 0, pieges: [] })
  const io = ioOf($)
  const graph = cacheEtat.graphCache.get(ref.cle)?.graph ?? (await loadGraph(io, ref).catch(avale('cache.graphe', null))) ?? (await buildMechanical(io, ref).catch(avale('cache.construction', null)))
  if (!graph) return rendre({ ...common, nom: ref.nom, manifestes: [], commandes: [], confirmation: 'a-confirmer', stats: null, journal: 0, pieges: [] })
  // Les workflows GitHub (dossier caché, absent du graphe) : listés sur le disque, comme à la porte (v3.17).
  const workflows = workflowsDe(await $.fs.list(`${normalizePath(ref.racine)}/${WORKFLOWS}`).then(l => l.map(e => e.name), () => []))
  const files = [...new Set([...Object.keys(graph.fichiers), ...workflows])]
  const paths = [...new Set([...MANIFESTES, ...manifestPaths(files)])]
  const texts = await Promise.all(paths.map(p => io.fs.read(`${normalizePath(ref.racine)}/${p}`).then(t => (typeof t === 'string' ? t : undefined), () => undefined)))
  const readMap: Record<string, string | undefined> = Object.fromEntries(paths.map((p, i) => [p, texts[i]]))
  const hashes = await hashFiles(porteCx($), ref.racine, paths.filter(p => readMap[p] !== undefined))
  const pv = graph.projet.verif
  const isConfirmed = !!pv && !needsConfirm(pv, hashes)
  let commandes = pv?.commandes ?? []
  let pieges = pv?.pieges ?? []
  if (isConfirmed) commandes = opts.crap ? commandes : withoutCrap(commandes)
  else {
    const sondes = Object.fromEntries(await Promise.all(SONDES.map(async p => [p, await io.fs.exists(`${normalizePath(ref.racine)}/${p}`).catch(() => false)] as const)))
    const found = detectCommands({ stack: graph.projet.stack, files, read: readMap, sondes, crap: opts.crap })
    commandes = found.commandes
    pieges = found.pieges
  }
  // Flutter du poste contre celui de .fvm : la version lue remplace le rappel générique.
  const fvm = fvmVersion(readMap)
  if (fvm) {
    const argv = withShell(['flutter', '--version', '--machine'], (await isWindows($)) ? 'windows' : 'posix')
    const out = await $.process.run(argv, { cwd: ref.racine, timeoutMs: 20_000 }).then(r => r.stdout, () => '')
    const trap = flutterVersionTrap(fvm, out)
    if (out) pieges = pieges.filter(p => !/attendu par \.fvm/.test(p))
    if (trap) pieges = [...pieges, trap]
  }
  return rendre({
    ...common,
    nom: ref.nom,
    stack: graph.projet.stack,
    manifestes: manifestsOf(files, readMap),
    commandes,
    confirmation: isConfirmed ? 'confirmee' : 'a-confirmer',
    ...(pv ? { verif: pv } : {}),
    commit: (await gitOut($, ref.racine, ['rev-parse', 'HEAD'])).trim(),
    stats: computeStats(graph, null, ref.nom),
    journal: graph.journal?.length ?? 0,
    pieges,
    web: await webDispo(porteCx($), ref, graph, readMap),
    mobile: await mobileDispo(porteCx($), ref, graph, readMap, true),
    livraison: await livraisonDispo(fluxCx($), ref.racine),
  })
}

// ── Les hooks ────────────────────────────────────────────────────────────

export const register: Register = (on, options) => {
  readOptions(options)

  on('session.start', async ($, e, next) => {
    await brancheErreurs($).catch(() => undefined)
    await $.command.register({
      name: 'revo-flow',
      description:
        'revo-flow <demande> : l’orchestrateur lit les specs, fait le plan, répartit les tâches entre des sous-agents et suit chacun dans le panneau · statut · panneau · stop · historique [n] : les derniers flows, leur coût et le bilan par modèle · papercuts [clear] : ce qui a gêné les agents sur ce projet · steward : les règles maison des PR (.claude/skills/steward/SKILL.md) tirées de ce que revo-flow a appris · bilan [n] : les n derniers flows du projet (30 par défaut), solides ou non, les échecs qui reviennent et le score par version · gout [clear] : le goût de l’utilisateur, tiré de ses refus · cache [projet | build [feature | --top N | --tout] | clear [feature] | mot-clé] : le graphe et les fiches de features du projet',
      argumentHint: '<demande> | statut | panneau | stop | historique [n] | papercuts [clear] | steward | bilan [n] | gout [clear] | cache [projet | build [feature|--top N|--tout] | clear [feature] | mot-clé]',
      // statut, panneau, stop et cache répondent tout de suite, même pendant un tour ; une nouvelle demande part
      // par prompt.submit, qui attend de toute façon que la session soit libre.
      immediate: true,
    })
    // Les outils (cache compris) ne sont déclarés qu'au premier /revo-flow ou `cache build` : sans le mod, aucune
    // description d'outil dans les requêtes. Après un rechargement en plein flow, on les redéclare.
    if (await read($, flowA)) {
      await registerTools($)
      if (opts.cache) await registerCacheTool($).catch(avale('cache.outil'))
      savedId = (await read($, flowA))?.id
    }
    await registerIndexer($)
    await registerVerifier($)
    // Rechargé en plein flow vérifié : la porte revient (gel, critères, tentatives) ; la base qui tournait est perdue.
    await restoreVerif(porteCx($)).catch(avale('porte.restauration'))
    await migrate($)
    await purge($)
    await loadTokens($)
    const usage = await $.session.usage()
    await update($, limits, () => usage.rateLimits.map(l => ({ ...l })))
    await update($, contextA, () => contextOf(usage.context))
    await update($, sessionCostA, () => usage.cost?.usd ?? 0)
    watchAgents($)
    // Redémarré (pas rechargé : l'état du flow est perdu) avec un flow en cours dans le store : Reprendre ou Abandonner,
    // demandé hors du démarrage pour ne pas le retenir.
    if (!(await read($, flowA))) $.clock.after(0, () => void offerResume(fluxCx($), e.isInteractive).catch(avale('reprise.offre')))
    return next(e)
  })

  on('command.run', { command: 'revo-flow' }, async ($, e) => {
    const args = e.args.trim()
    const word = args.toLowerCase()
    const flow = await read($, flowA)

    if (!args || word === 'statut' || word === 'status') return { text: statusText(flow) }
    if (word === 'doctor') return { text: await doctorCommand($) }
    if (word === 'version') return { text: versionText(await lireVersion($)) }
    const hist = /^(historique|history)(?:\s+(\d+))?$/.exec(word)
    if (hist) return { text: historyText(await $.store.get(JOURNAL_KEY), hist[2] ? Math.max(1, Number(hist[2])) : 10) }
    // `papercuts [clear]` (v3.7), `steward`, `bilan [n]` et `gout [clear]` (v3.13) : ce que revo-flow sait du projet courant.
    const sous = await sousCommande($, word)
    if (sous !== undefined) return { text: sous }
    if (word === 'stop') {
      let isStopped = false
      if (flow?.agents.some(a => a.status === 'running')) {
        // Sans personne à qui demander, on arrête tout : c'est ce que « stop » veut dire. Dialogue fermé : rien ne change.
        const answer = await askOr($, 'Des agents revo-flow tournent encore. Les arrêter ?', ['Tout arrêter', 'Garder les agents'], {
          headless: 'Tout arrêter',
          dismissed: '',
        })
        if (!answer) return { text: 'revo-flow : stop annulé, le flow continue.' }
        isStopped = answer !== 'Garder les agents'
      } else isStopped = flow !== null && leadTurnId !== undefined
      if (isStopped) await stopAll($)
      else await stopProofs(porteCx($), gate)
      await update($, flowA, () => null)
      // Plus de flow : plus d'instantané à reprendre.
      await saveFlow($).catch(avale('flow.sauvegarde'))
      if (await isPaneShown($)) await $.ui.close({ id: PANE })
      return {
        text: isStopped
          ? 'revo-flow : flow arrêté, agents et orchestrateur interrompus ; barre et panneau retirés.'
          : 'revo-flow : flow arrêté, barre et panneau retirés. Les agents déjà lancés continuent jusqu’au bout.',
      }
    }
    if (word === 'panneau') {
      if (await isPaneShown($)) {
        await setFlow($, f => ({ ...f, isPaneClosed: true }))
        await $.ui.close({ id: PANE })
        return { text: 'revo-flow : panneau masqué. /revo-flow panneau pour le rouvrir.' }
      }
      await setFlow($, f => ({ ...f, isPaneClosed: false }))
      const opened = await openPane($)
      return { text: opened.isPlaced ? 'revo-flow : panneau affiché.' : `revo-flow : panneau en attente (${opened.reason}).` }
    }
    // `cache …` / `graphe …` : le cache projet. Hors de la grammaire stricte, c'est une demande ordinaire.
    const cmd = /^(cache|graphe)(?:\s+([\s\S]*))?$/i.exec(args)
    if (cmd) {
      try {
        const done = await cacheCommand(fluxCx($), cmd[1]!.toLowerCase(), (cmd[2] ?? '').trim())
        if (done) return done
      } catch (err) {
        return { text: `revo-flow cache : ${errText(err)}` }
      }
    }

    // Un flow encore en cours n'est jamais remplacé sans accord : ses agents ne seraient plus suivis.
    if (flow && flow.phase !== 'done') {
      const busy = flow.agents.filter(a => a.status === 'running').length
      const answer = await askOr(
        $,
        `Le flow « ${flow.title} » n’est pas fini${busy ? ` (${busy} agent${busy > 1 ? 's' : ''} au travail)` : ''}. Le remplacer par cette demande ?`,
        ['Remplacer', 'Garder le flow en cours'],
        { headless: 'Remplacer', dismissed: 'Garder le flow en cours' },
      )
      if (answer !== 'Remplacer') return { text: `revo-flow : demande non lancée, « ${flow.title} » continue. /revo-flow stop pour l’arrêter.` }
      if (busy) await stopAll($)
    }
    watchAgents($)
    // Une nouvelle demande : le panneau s'ouvre sur « En attente du plan d'exécution » ; les agents n'y entrent qu'avec le plan.
    await registerTools($)
    if (opts.cache) await registerCacheTool($).catch(avale('cache.outil'))
    const now = await $.clock.now()
    const { project, branch } = await projectHeader($)
    claimed.clear()
    const repere = await repereDemande(imagesCx($))
    await conseilleClaude($).catch(avale('claude.version'))
    await update($, flowA, () => ({
      ...repere,
      id: String(now),
      request: args,
      title: draftTitle(args),
      summary: '',
      project,
      branch,
      phase: 'planning' as const,
      startedAt: now,
      agents: [],
    }))
    const model = await $.session.model()
    await update($, leadA, () => ({ ...LEAD0, modelId: model }))
    await update($, entries, () => [])
    // L'instantané du nouveau flow remplace celui de l'ancien.
    await saveFlow($).catch(avale('flow.sauvegarde'))
    try {
      if (!(await isPaneShown($))) await openPane($)
    } catch {
      // le panneau ne doit jamais bloquer la demande
    }
    // Le brief du cache (si une fiche correspond, après confirmation) ; sans graphe possible, on continue sans.
    const brief = await startFlowCache(fluxCx($), String(now), args).catch(avale('cache.brief'))
    // Les papercuts connus du projet (v3.7), 5 au plus, avec le brief du cache ; le compte du panneau repart de zéro pour ce flow.
    const papercutsNote = await startPapercuts(fluxCx($), String(now)).catch(avale('papercuts.depart'))
    // Le goût de l'utilisateur (v3.13) : ses refus passés, global puis projet ; [] sans goût.
    const goutNote = await startGout(fluxCx($)).catch(avale('gout.depart', []))
    // Le coffre Obsidian (v3.9) : [] sans coffre ; son bloc va entre le brief du cache et les papercuts.
    const coffreNote = await startCoffre(fluxCx($), args, String(now))
    // Les commandes de vérification du projet (confirmées une fois), puis la base de référence en fond ; jamais bloquant.
    const verifNote = await startVerif(porteCx($), String(now)).catch(avale('porte.depart'))
    // Les agents installés (option agents) : leur bloc suit le rôle d'orchestrateur, qui les propose à l'étape « Équipe ».
    agentsInstalles = await loadAgents($).catch(avale('agents.chargement', []))
    const agentsNote = catalogueBrief(agentsInstalles)
    // Le rôle d'orchestrateur est une note cachée laissée au modèle par la commande ; la demande part ensuite
    // comme si l'utilisateur l'avait tapée. Sans /revo-flow, rien de tout cela n'est ajouté.
    $.clock.after(0, () => void $.prompt.submit({ text: args, asUser: true }).catch(avale('prompt.demande')))
    return {
      text: `revo-flow : ${modelLabel(model)} lit la demande et les specs, puis prépare le plan et l’équipe d’agents…`,
      context: [
        leadBrief(opts.cache, opts.verif !== 'off', opts.crap, agentsInstalles.length > 0, opts.architecture && hasVerifier, opts.leger),
        ...(agentsNote ? [agentsNote] : []),
        ...(brief ? [brief] : []),
        ...coffreNote,
        ...(papercutsNote ? [papercutsNote] : []),
        ...goutNote,
        ...(verifNote ? [verifNote] : []),
      ],
    }
  })

  // Des images envoyées pendant un flow (v3.18) : gardées pour les agents à venir, leur chemin donné à l'orchestrateur.
  on('prompt.submit', async ($, e, next) => {
    const context = await imagesDuMessage(imagesCx($), e.attachments).catch(avale('images.message', []))
    return next(context.length ? { ...e, context: [...(e.context ?? []), ...context] } : e)
  })

  on('turn.start', async ($, e, next) => {
    // Le dernier tour de l'orchestrateur se compte même hors flow : la ligne de fin de tour en a besoin.
    if (e.agentId === undefined) {
      leadTurnId = e.turnId
      stopAttendu = true
      const at = await $.clock.now()
      await update($, lastTurnA, () => ({ at, durationMs: 0, tokens: EMPTY, modelId: '', costUsd: 0, isLive: true }))
    }
    const flow = await read($, flowA)
    if (flow) await update($, isBusy, () => true)
    // Un agent tenu pour fini (waiting après son tour) que son travail de fond réveille : il reprend, le flow aussi.
    const woken = e.agentId && flow && flow.phase !== 'done' ? flow.agents.find(a => a.agentId === e.agentId && (a.status === 'done' || (a.status === 'failed' && reworks.has(e.agentId!)))) : undefined
    if (woken) {
      const rework = reworks.get(e.agentId!)
      reworks.delete(e.agentId!)
      await setAgent($, woken.key, ({ endedAt: _end, ...x }) => ({
        ...x,
        status: 'running',
        hasEndedTurn: false,
        ...(rework ? { tasks: reworkTasks(x.tasks, rework), hasReported: false } : {}),
      }))
      if (rework) $.ui.toast(`revo-flow : « ${woken.name} » reprend : ${rework}`)
      await setFlow($, f => (f.phase === 'review' ? { ...f, phase: 'running' } : f))
    }
    // Un agent en attente (ou réarmé pour une relance) repris par SendMessage : même id, même contexte, suivi de nouveau.
    const resumed =
      e.agentId && flow ? flow.agents.find(a => !a.agentId && a.lastAgentId === e.agentId && (a.status === 'blocked' || a.status === 'waiting')) : undefined
    if (resumed && e.agentId) {
      const at = await $.clock.now()
      claimed.add(resumed.key)
      rearmTrajectoire(papercutsEtat, flow!.id, resumed.key)
      await setAgent($, resumed.key, ({ waitingFor: _w, endedAt: _end, bloque: _b, ...x }) => ({
        ...x,
        agentId: e.agentId!,
        status: 'running',
        startedAt: at,
        lastActiveAt: at,
        hasEndedTurn: false,
        attempts: x.status === 'blocked' ? (x.attempts ?? 1) + 1 : (x.attempts ?? 1),
      }))
      await setFlow($, ({ endedAt: _end, ...f }) => ({ ...f, phase: f.phase === 'review' || f.phase === 'done' || f.phase === 'dispatch' ? 'running' : f.phase }))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      if (leadTurnId === e.turnId) leadTurnId = undefined
      const at = await $.clock.now()
      // La fin du tour fait foi : son usage (toutes requêtes comprises) remplace le cumul, s'il est connu.
      const u = e.usage
      await update($, lastTurnA, t => ({
        at: t?.at ?? at - e.durationMs,
        durationMs: e.durationMs,
        isLive: false,
        tokens: u ? addUsage(EMPTY, u) : (t?.tokens ?? EMPTY),
        costUsd: u ? costUsd(u.model, u) : (t?.costUsd ?? 0),
        modelId: u?.model ?? t?.modelId ?? '',
      }))
    }
    // Un sous-agent de construction de fiches : fini seulement quand Claude Code le dit.
    if (e.agentId && cacheEtat.builders.has(e.agentId)) {
      await syncBuilders(fluxCx($)).catch(avale('cache.indexeurs'))
      return next(e)
    }
    const flow = await read($, flowA)
    if (!flow) {
      if (!e.agentId) {
        stoppedTurns.delete(e.turnId)
        await update($, isBusy, () => false)
      }
      return next(e)
    }
    if (e.agentId) {
      // Le vérificateur : son verdict par critère va au panneau (VerifView.criteres).
      if (verifierAgents.has(e.agentId) && e.answer) {
        await readVerdicts(porteCx($), e.answer).catch(avale('porte.verdicts'))
        pendingVerifiers.delete(e.agentId)
      }
      const a = flow.agents.find(x => x.agentId === e.agentId)
      if (a) {
        await setAgent($, a.key, x => ({ ...x, hasEndedTurn: true, isDoing: false }))
        await syncAgents($)
      }
      return next(e)
    }
    await update($, isBusy, () => false)
    // Le tour d'un flow arrêté puis remplacé : le nouveau flow n'a rien à en tirer.
    if (stoppedTurns.delete(e.turnId) && !flow.isStopped) return next(e)
    // Interrompu avant même le plan : il n'y a rien à suivre, le flow est abandonné.
    if (e.reason === 'aborted' && flow.phase === 'planning') {
      await update($, flowA, () => null)
      await saveFlow($).catch(avale('flow.sauvegarde'))
      $.ui.toast('revo-flow : flow annulé')
      return next(e)
    }
    await update($, leadA, l => ({ ...l, isDoing: false }))
    await syncAgents($)
    // L'orchestrateur a fini son tour après que tous les agents ont fini : c'était sa conclusion.
    const now = await read($, flowA)
    // Un vérificateur lancé après les agents (revue d'architecture) n'a pas encore répondu : la conclusion viendra après sa réponse.
    const attendJuge = !now?.isStopped && (await verifierRunning(porteCx($)).catch(avale('porte.juge', false)))
    if (now && !attendJuge && (now.phase === 'review' || now.phase === 'running') && (allFinished(now) || now.isStopped)) await concludeFlow($, now, e.reason)
    return next(e)
  })

  // Chaque requête : l'effort choisi pour le sous-agent, et les tokens attribués à qui les a consommés.
  on('turn.step', async function* ($, e, next) {
    const flow = await read($, flowA)
    const a = flow && e.agentId ? flow.agents.find(x => x.agentId === e.agentId) : undefined
    // Un modèle sans effort n'en reçoit pas : on ne fixe l'effort que là où la requête en porte un. Un agent installé qui déclare
    // son effort garde le sien.
    const step = a && e.effort !== undefined && !ownEffort(a) ? { ...e, effort: a.effort } : e
    const r = yield* next(step)
    try {
      const u = r.usage ?? undefined
      await recordUsage($, u)
      if (u && !e.agentId) {
        await update($, lastTurnA, t =>
          t?.isLive ? { ...t, modelId: step.model, tokens: addUsage(t.tokens, u), costUsd: t.costUsd + costUsd(step.model, u) } : t,
        )
      }
      const b = u && e.agentId ? cacheEtat.builders.get(e.agentId) : undefined
      if (b && u) {
        // Un sous-agent de construction : ses tokens et son coût, pour la ligne « build » des vues.
        b.tokens += total(addUsage(EMPTY, u))
        b.costUsd += costUsd(step.model, u)
        b.model = step.model
        cacheEtat.lastBuild = { feature: b.features.join(', '), tokens: b.tokens, costUsd: b.costUsd }
        await refreshStats(fluxCx($))
      }
      if (flow && u) {
        if (!e.agentId) {
          await update($, leadA, l => ({
            ...l,
            modelId: step.model,
            ...(step.effort !== undefined ? { effort: String(step.effort) } : {}),
            tokens: addUsage(l.tokens, u),
            costUsd: l.costUsd + costUsd(step.model, u),
          }))
        } else if (scouts.has(e.agentId)) {
          // Un éclaireur : ses tokens et son coût, pas son modèle, vont à l'orchestrateur qui l'a lancé.
          await update($, leadA, l => ({ ...l, tokens: addUsage(l.tokens, u), costUsd: l.costUsd + costUsd(step.model, u) }))
        } else if (a) {
          const now = await $.clock.now()
          await setAgent($, a.key, x => ({
            ...x,
            hasEndedTurn: false,
            lastActiveAt: now,
            modelId: step.model,
            observe: observeStep(step, ownEffort(a)),
            tokens: addUsage(x.tokens, u),
            costUsd: x.costUsd + costUsd(step.model, u),
          }))
        }
        // Le budget du flow (v3.6) : l'alerte à 80 %, la question à 100 % (posée en fond, sans retenir la requête).
        await checkBudget($)
      }
    } catch (err) {
      avale('tour.comptage')(err)
      // le comptage ne doit jamais gêner le tour
    }
    return r
  })

  // Un sous-agent lancé par l'orchestrateur : son modèle, et ses tâches ajoutées à son prompt.
  on('agent.spawn', async ($, e, next) => {
    // L'agent de construction des fiches du cache : ni refusé avant le plan, ni inscrit dans le flow.
    if ([e.description, e.name ?? ''].some(s => s.startsWith(BUILDER)) || e.subagentType === `${PLUGIN}:${INDEXER}`) return next(e)
    const flow = await read($, flowA)
    if (!flow || e.fork || e.workflow || e.isTeammate || e.parentAgentId) return next(e)
    // Pas d'agent avant le plan : l'orchestrateur lit les specs lui-même, pose le plan, puis lance l'équipe. Seule
    // exception, après accord de l'utilisateur : un éclaireur Explore (lecture seule), moins cher qu'une lecture large
    // faite par le modèle de la session.
    if (flow.phase === 'planning') {
      if (e.subagentType !== 'Explore') {
        return {
          deny: `revo-flow : aucun sous-agent avant le plan, sauf un éclaireur Explore (lecture seule, après accord de l’utilisateur). Lis les specs toi-même ou lance un Explore, appelle ${PLAN_TOOL}, puis lance les agents prévus.`,
        }
      }
      const answer = await askOr(
        $,
        `L’orchestrateur veut un éclaireur en lecture seule avant le plan : « ${e.description} »${e.model ? ` (${modelLabel(e.model)})` : ''}. L’autoriser ?`,
        ['Autoriser', 'Refuser'],
        { headless: 'Autoriser', dismissed: 'Refuser' },
      )
      if (answer !== 'Autoriser') {
        return { deny: `revo-flow : éclaireur refusé par l’utilisateur. Lis les specs toi-même, puis appelle ${PLAN_TOOL}.` }
      }
      const r = await next(e)
      if (r.deny === undefined && r.agentId) {
        scouts.add(r.agentId)
        $.ui.toast(`revo-flow : éclaireur « ${e.description} » lancé`)
      }
      return r
    }
    if (flow.phase === 'dispatch' && !flow.isApproved) {
      return { deny: 'revo-flow : le plan attend la validation de l’utilisateur. Attends sa réponse avant de lancer les agents.' }
    }
    const a = matchAgent(
      flow.agents.filter(x => !claimed.has(x.key)),
      e.description,
      e.name,
    )
    if (!a) {
      // Un agent du plan déjà au travail, lancé une seconde fois sous le même nom (un « lance maintenant » arrivé en retard) : refusé,
      // sinon le double partirait hors plan, sans suivi, sur les mêmes fichiers.
      const twin = runningTwin(flow.agents.filter(x => claimed.has(x.key)), e.description, e.name)
      if (twin) return { deny: `revo-flow : « ${twin.name} » est déjà lancé et travaille. Ne le lance pas une seconde fois ; attends son rapport.` }
      // Un vérificateur lancé hors plan : sa tâche (critères, diff, commandes) s'ajoute à son prompt et son Bash sera filtré.
      if (e.subagentType !== VERIFIER_TYPE) return next(e)
      const task = await verifierBrief(porteCx($)).catch(avale('porte.brief'))
      const r = await next(task ? { ...e, prompt: `${e.prompt}\n\n${task}${await agentImages(imagesCx($))}` } : e)
      if (r.deny === undefined && r.agentId) {
        verifierAgents.add(r.agentId)
        pendingVerifiers.add(r.agentId)
      }
      return r
    }
    // L'ordre du plan (v3.6) : un agent part quand ceux de son « apres » ont fini (le vérificateur, quand tous les autres ont fini).
    const denied = launchDenial(flow, a)
    if (denied) return { deny: denied }
    // Le vérificateur part comme les autres agents, au premier plan ou en arrière-plan : l'outil Agent de l'application de bureau ne
    // propose que l'arrière-plan (v3.1.1). Sa preuve se suit en direct quand même : chaque action va au panneau et sur l'appareil.
    claimed.add(a.key)
    const others = flow.agents.filter(x => x.key !== a.key).map(x => x.name)
    const failedNote = orderNote($, flow, a)
    // L'extrait de la fiche servie qui concerne cet agent, après ses consignes.
    const extract = await agentCacheExtract(fluxCx($), a, e.prompt)
    // La vérification (v2) : la consigne « verif lancer » si la porte est active ; la consigne du testeur et les critères pour un
    // testeur ; la tâche du vérificateur (critères, diff, commandes, triches) pour un vérificateur, dont le type est imposé.
    const isVerifOn = !!gate && gate.flowId === flow.id && gate.mode !== 'off'
    const criteres = gate?.flowId === flow.id ? gate.criteres : []
    const tester = isTester(a) ? `\n\n${TESTER_BRIEF}${criteres.length ? `\n\nCritères d'acceptation du plan :\n${criteres.map(c => `- ${c.id} : ${c.texte}`).join('\n')}` : ''}` : ''
    const verifier = isVerifier(a) ? await verifierBrief(porteCx($)).catch(avale('porte.brief')) : undefined
    // Les papercuts connus du projet (v3.7), 3 au plus, à la fin du prompt.
    const papercuts = await agentPapercuts(fluxCx($))
    // Les notes du coffre que la mission cite (v3.9), après l'extrait du cache : '' sans coffre.
    const coffre = await agentCoffre(fluxCx($), a, e.prompt)
    // Les captures et maquettes jointes par l'utilisateur (v3.18), par leur chemin : '' sans image.
    const images = await agentImages(imagesCx($))
    const prompt = `${e.prompt}\n\n${agentBrief(a, await agentCacheMode(fluxCx($)), others, isVerifOn, opts.crap, opts.papercuts)}${failedNote}${tester}${verifier ? `\n\n${verifier}` : ''}${images}${extract ? `\n\n${extract.text}` : ''}${coffre}${papercuts ? `\n\n${papercuts}` : ''}`
    const r = await next({ ...e, prompt, ...spawnType(a) })
    if (r.deny !== undefined || !r.agentId) {
      claimed.delete(a.key)
      return r
    }
    if (isTester(a)) testerAgents.add(r.agentId)
    if (isVerifier(a) || e.subagentType === VERIFIER_TYPE) {
      verifierAgents.add(r.agentId)
      pendingVerifiers.add(r.agentId)
    }
    if (extract) await served(fluxCx($), extract.cle, extract.hits, tokensOf(extract.text)).catch(avale('cache.servi'))
    const agentId = r.agentId
    const now = await $.clock.now()
    // Un agent en attente relancé directement par l'orchestrateur (sans relaunch) : c'est une nouvelle tentative.
    const rework = a.status === 'done' || a.status === 'failed' ? reworkTitle(e.prompt, redCommands()) : undefined
    if (rework) $.ui.toast(`revo-flow : « ${a.name} » reprend : ${rework}`)
    // Un nouveau lancement repart sans alerte d'agent bloqué (v3.7).
    rearmTrajectoire(papercutsEtat, flow.id, a.key)
    await setAgent($, a.key, ({ waitingFor: _w, bloque: _b, ...x }) => ({
      ...x,
      ...(rework ? { tasks: reworkTasks(x.tasks, rework), hasReported: false } : {}),
      agentId,
      modelId: r.model,
      status: 'running',
      startedAt: now,
      lastActiveAt: now,
      hasEndedTurn: false,
      attempts: x.status === 'blocked' ? (x.attempts ?? 1) + 1 : (x.attempts ?? 1),
    }))
    // Un agent en attente relancé après la fin du flow (l'orchestrateur prévenu le relance) : le flow repart.
    await setFlow($, ({ endedAt, ...f }) =>
      f.phase === 'dispatch' || (a.status === 'blocked' && (f.phase === 'review' || f.phase === 'done'))
        ? { ...f, phase: 'running' }
        : { ...f, ...(endedAt !== undefined ? { endedAt } : {}) },
    )
    // L'exécution commence : c'est maintenant que le panneau s'ouvre.
    try {
      const shown = await read($, flowA)
      if (shown && !shown.isPaneClosed && !(await isPaneShown($))) await openPane($)
    } catch {
      // le panneau ne doit jamais gêner le lancement
    }
    return r
  })

  // L'orchestrateur pose son plan : les agents, leur modèle, leur effort et leurs tâches. Selon l'option
  // « validerPlan », l'utilisateur le valide avant que l'outil ne réponde : aucun agent ne part sans son accord.
  on('tool.call', { tool: PLAN_TOOL }, async ($, e) => {
    const flow = await read($, flowA)
    if (!flow) return { deny: 'revo-flow : aucun flow en cours. L’utilisateur doit lancer /revo-flow <demande>.' }
    if (e.agentId) return { deny: 'revo-flow : seul l’orchestrateur pose le plan.' }
    if (flow.agents.some(a => a.agentId)) return { deny: 'revo-flow : le plan est déjà en cours d’exécution, il ne peut plus être remplacé.' }
    const parsed = parsePlan(e as unknown as Record<string, unknown>)
    if ('error' in parsed) return { deny: `Plan refusé : ${parsed.error}` }
    const typed = await withKnownTypes($, parsed.plan)
    if ('error' in typed) return { deny: `Plan refusé : ${typed.error}` }
    const { plan } = typed
    claimed.clear()
    // Les images jointes à la demande (v3.18) : lues maintenant, la transcription les porte à coup sûr.
    const nbImages = await imagesDeLaDemande(imagesCx($))
    // Le mode léger : un seul agent, 1 ou 2 fichiers déclarés, sans critère ; la porte suffit, sans revue d'architecture.
    const leger = opts.leger && opts.verif !== 'off' && estLeger(plan)
    // Les critères d'acceptation (lot 2) : à la porte (vérificateur, testeur) et au panneau.
    if (gate && gate.flowId === flow.id) {
      const g = gate
      g.leger = leger
      g.criteres = plan.criteres ?? []
      g.verdicts = undefined
      await persistVerif(porteCx($), g)
      await update($, verifA, v => {
        if (!v) return v
        const { criteres: _c, ...rest } = v
        return g.criteres.length ? { ...rest, criteres: { total: g.criteres.length, ok: 0, verdicts: [] } } : rest
      })
    }
    // Le budget (v3.6) : l'estimation du plan et son plafond, dans le dialogue et le plan.md ; jamais bloquant.
    const { budget, line } = await planBudget(fluxCx($), plan).catch(avale('plan.budget', { budget: undefined, line: undefined }))
    // Le plan en .md : un fichier à garder ou à rouvrir (bouton « plan.md » du panneau) ; il ne bloque jamais le plan.
    const planFile = await writePlanFile(fluxCx($), plan, flow, line).catch(avale('plan.fichier'))
    await setFlow($, ({ budget: _b, leger: _l, ...f }) => ({
      ...f,
      ...(leger ? { leger: true as const } : {}),
      title: plan.title,
      summary: plan.summary,
      phase: 'dispatch',
      isApproved: !opts.validerPlan,
      planFile,
      agents: plan.agents.map(a => ({ ...a, status: 'waiting' as const, tokens: EMPTY, costUsd: 0 })),
      ...(budget ? { budget } : {}),
    }))
    if (opts.validerPlan) {
      const d = await decide($, plan, line, leger)
      if (!d.isLaunched) {
        await resetPlan($)
        return { result: (d.note ? `${CANCELLED} Sa réponse : « ${d.note} »` : CANCELLED) as never }
      }
      await setFlow($, f => ({ ...f, isApproved: true }))
    }
    return { result: `${dispatchText(plan, leger)}${imagesPlan(nbImages)}` as never }
  }).catch(() => avale('hook.plan', { deny: 'revo-flow : le plan n’a pas pu être enregistré, réessaie.' })('plantage du hook, erreur non transmise'))

  // Le dialogue de validation du plan : le plan en markdown s'affiche en aperçu à côté de « Lancer » et « Annuler ».
  // $.ui.ask passe par l'outil AskUserQuestion, que ce hook voit (seul le hook qui pose la question est sauté).
  // Une surface qui n'affiche pas les aperçus (l'IDE Orca) refuse la question entière : elle est reposée sans aperçu, sinon
  // ce refus serait pris pour un Échap et le plan annulé sans que l'utilisateur ait rien vu.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const preview = pendingPreview
    const input = e as unknown as { questions?: { question?: string; header?: string; options?: { label: string }[] }[] }
    const q = input.questions?.length === 1 ? input.questions[0] : undefined
    if (!preview || !q || q.header !== PLUGIN || q.question !== preview.question) return next(e)
    const avec = await next({ ...e, questions: [{ ...q, options: (q.options ?? []).map(o => ({ ...o, preview: preview.markdown })) }] } as typeof e)
    return refusApercu(avec) ? next(e) : avec
  }).catch(($, e, next) => next(e))

  // Un sous-agent signale une tâche : sa barre avance. « attente » note qui il attend (waitingFor) ; tout autre
  // statut retire l'attente : l'agent a repris.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const input = e as unknown as { tache?: unknown; statut?: unknown; agent?: unknown; attend?: unknown }
    const flow = await read($, flowA)
    const a = flow?.agents.find(x => (e.agentId ? x.agentId === e.agentId : x.key === slug(String(input.agent ?? ''))))
    if (!flow || !a) return { result: 'revo-flow : pas de liste de tâches revo-flow pour cet agent, rien à suivre.' as never }
    const n = Number(input.tache)
    const statut = String(input.statut ?? 'en_cours')
    const tasks = applyStep(a.tasks, n, statut)
    if (!tasks) return { deny: `revo-flow : « tache » doit être un numéro entre 1 et ${a.tasks.length}.` }
    const head = `tâche ${Math.round(n)}/${a.tasks.length}`
    if (slug(statut) === 'attente') {
      const asked = String(input.attend ?? '').trim()
      const target = findAgent(flow.agents, asked, a.key)
      if (target?.status === 'done') {
        await setAgent($, a.key, ({ waitingFor: _w, ...x }) => ({ ...x, tasks, hasReported: true }))
        return { result: `revo-flow : « ${target.name} » a déjà fini : continue (${head}).` as never }
      }
      const since = await $.clock.now()
      const name = target?.name ?? (asked.slice(0, 60) || 'un autre agent')
      await setAgent($, a.key, x => ({ ...x, tasks, hasReported: true, waitingFor: { ...(target ? { key: target.key } : {}), name, since } }))
      const then = target
        ? `revo-flow te relancera quand « ${name} » aura fini`
        : `ce n’est pas un agent du plan : l’orchestrateur sera prévenu à la fin de ton tour`
      return { result: `ok — ${head} en attente de « ${name} » : termine ta réponse en précisant ce qui te manque ; ${then}.` as never }
    }
    await setAgent($, a.key, ({ waitingFor: _w, ...x }) => ({ ...x, tasks, hasReported: true }))
    return { result: `ok — ${head} (${tasks[Math.round(n) - 1]!.title}) : ${statut}` as never }
  }).catch(() => avale('hook.suivi', { result: 'revo-flow : suivi indisponible, continue tes tâches.' as never })('plantage du hook, erreur non transmise'))

  // L'outil cache : autorisé en planification et hors flow ; aucune exception ne remonte, l'erreur est dite en texte.
  on('tool.call', { tool: CACHE_TOOL }, async ($, e) => {
    try {
      return { result: (await cacheTool(fluxCx($), e as unknown as CacheCall)) as never }
    } catch (err) {
      return { result: `revo-flow cache : ${errText(err)}` as never }
    }
  }).catch(() => avale('hook.cache', { result: 'revo-flow cache : indisponible pour l’instant, continue sans.' as never })('plantage du hook, erreur non transmise'))

  // L'outil papercut (v3.7) : aucune exception ne remonte, l'erreur est dite en texte.
  on('tool.call', { tool: PAPERCUT_TOOL }, async ($, e) => {
    try {
      return { result: (await papercutTool(fluxCx($), e as unknown as Record<string, unknown> & { agentId?: string })) as never }
    } catch (err) {
      return { result: `revo-flow papercut : ${errText(err)}` as never }
    }
  }).catch(() => avale('hook.papercut', { result: 'revo-flow papercut : indisponible pour l’instant ; continue ta tâche.' as never })('plantage du hook, erreur non transmise'))

  // L'outil gout (v3.13) : goutTool ne lève jamais, l'erreur est dite en texte.
  on('tool.call', { tool: GOUT_TOOL }, async ($, e) => ({ result: (await goutTool(fluxCx($), e as unknown as Record<string, unknown> & { agentId?: string })) as never })).catch(() =>
    avale('hook.gout', { result: 'revo-flow gout : indisponible pour l’instant ; continue.' as never })('plantage du hook, erreur non transmise'),
  )

  // L'outil coffre (v3.9) : coffreTool ne lève jamais, l'erreur est dite en texte.
  on('tool.call', { tool: COFFRE_TOOL }, async ($, e) => ({ result: (await coffreTool(fluxCx($), e as unknown as CoffreAppel)) as never })).catch(() =>
    avale('hook.coffre', { result: 'revo-flow coffre : indisponible pour l’instant, continue sans.' as never })('plantage du hook, erreur non transmise'),
  )

  // L'outil verif : aucune exception ne remonte, l'erreur est dite en texte.
  on('tool.call', { tool: VERIF_TOOL }, async ($, e) => {
    try {
      return { result: (await verifTool(porteCx($), e as unknown as Record<string, unknown> & { agentId?: string })) as never }
    } catch (err) {
      return { result: `revo-flow verif : ${errText(err)}` as never }
    }
  }).catch(() => avale('hook.verif', { result: 'revo-flow verif : indisponible pour l’instant ; continue, la porte de fin vérifiera.' as never })('plantage du hook, erreur non transmise'))

  // L'outil mobile (v3.1) : chaque action est montrée dans le panneau pendant qu'elle se fait (l'utilisateur regarde l'appareil) ;
  // aucune exception ne remonte, l'erreur est dite en texte.
  on('tool.call', { tool: MOBILE_TOOL }, async ($, e) => {
    const input = e as unknown as Record<string, unknown> & { agentId?: string }
    const flow = await read($, flowA)
    const who = flow && flow.phase !== 'done' ? whoIs(flow, input.agentId) : undefined
    const label = describeCall(MOBILE_TOOL, input)
    if (who) await setActivity($, who, { doing: label, isDoing: true, filePath: '', reason: '' }).catch(avale('suivi.mobile'))
    let result: string
    try {
      result = await mobileActionTool(porteCx($), input)
    } catch (err) {
      result = `revo-flow mobile : ${errText(err)}`
    }
    if (who) {
      const prev = who === 'lead' ? await read($, leadA) : (await read($, flowA))?.agents.find(a => a.key === who)
      await setActivity($, who, { isDoing: false, history: [...(prev?.history ?? []), label].slice(-3) }).catch(avale('suivi.mobile'))
    }
    return { result: result as never }
  }).catch(() => avale('hook.mobile', { result: 'revo-flow mobile : indisponible pour l’instant ; juge non vérifiable ce qui demande l’appareil.' as never })('plantage du hook, erreur non transmise'))

  // Le gel des tests (lot 2) : le testeur n'édite que des tests, un test gelé ne se modifie que par son auteur. Fermé : un
  // plantage refuse l'édition tant que le gel est actif.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const deny = await editDenial(porteCx($), e)
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => (isGelActive() ? { deny: GEL_ERROR } : next(e)))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const deny = await editDenial(porteCx($), e)
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => (isGelActive() ? { deny: GEL_ERROR } : next(e)))
  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => {
    const deny = await editDenial(porteCx($), e)
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => (isGelActive() ? { deny: GEL_ERROR } : next(e)))

  // Les tests moins longs (v3.16) : pendant un flow dont la porte est active, un sous-agent implémenteur ne lance pas de tests larges
  // (refus) ; et une seule commande de tests à la fois sur la machine (verrou), pour tous, porte comprise. Ouvert : un plantage laisse passer.
  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const tests = commandeTests(text(input.command), e.tool === 'PowerShell' ? 'powershell' : 'bash')
    if (!tests) return next(e)
    const lu = await read($, flowA)
    const flow = lu && lu.phase !== 'done' ? lu : undefined
    const deny = refusAvantVerrou(flow, e, text(input.command), tests)
    if (deny) return { deny }
    const io = await verrouIo($, next.signal, () => next.budget.remainingMs)
    if (!io) return next(e)
    const arriere = input.run_in_background === true
    const projet = baseName((await projectRoot($).catch(() => undefined)) ?? '')
    const prise = await prendreVerrou(io, { acteur: acteurTests(flow, e.agentId), projet, commande: tests.commande, dureeMs: bashDuree(input.timeout, arriere), sansFin: arriere })
    if (!prise.ok) return { deny: refusVerrou(prise, await $.clock.now()) }
    try {
      return await next(e)
    } finally {
      await prise.relacher().catch(avale('tests.verrou'))
    }
  }).catch(($, e, next) => {
    avale('tests.garde')('plantage du hook, appel laissé passer')
    return next(e)
  })

  // Les garde-fous (v3.10) : pendant un flow, une lecture de secrets, une commande destructive ou une écriture hors du dépôt est signalée
  // (avertir : toast, l'appel passe) ou refusée (refuser). Ouvert : un plantage du contrôle laisse passer l'appel.
  on('tool.call', { tool: GARDE_OUTILS }, async ($, e, next) => {
    const deny = await gardeDenial(gardeCx($), e as unknown as GardeEvent)
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => {
    avale('garde.flow')('plantage du hook, appel laissé passer')
    return next(e)
  })

  // La porte de fin (§2 étapes 10 à 12) : la fin de tour de l'orchestrateur en conclusion attend la porte. Sans .catch qui
  // refuse : un plantage laisse finir (porte ouverte), et le flow est marqué « non vérifié (erreur de revo-flow) ».
  on('classic.Stop', async ($, e, next) => {
    stopAttendu = false
    let reason: string | undefined
    try {
      reason = await stopGate(porteCx($), e)
    } catch (err) {
      avale('porte.fin')(err)
      if (gate) gate.erreur = true
    }
    return reason ? { block: reason } : next(e)
  })

  // Le vérificateur n'est proposé au modèle que pendant un flow (même sans commande de vérification, il lit et juge les critères).
  on('agent.offer', { agent: VERIFIER_TYPE }, async ($, e, next) => {
    const flow = await read($, flowA)
    return flow && flow.phase !== 'done' ? next(e) : { isOffered: false }
  })

  // L'agent de construction n'est lancé que par /revo-flow cache build : le modèle ne le voit pas.
  on('agent.offer', { agent: `${PLUGIN}:${INDEXER}` }, () => ({ isOffered: false }))

  // Ce que chacun fait en direct, et les fichiers modifiés : seulement pendant un flow.
  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    if (tool === PLAN_TOOL || tool === STEP_TOOL || tool === VERIF_TOOL || tool === MOBILE_TOOL || tool === PAPERCUT_TOOL) return next(e)
    if (tool === 'SendMessage' && e.agentId === undefined) await noteRework($, e as unknown as Record<string, unknown>).catch(avale('suivi.relances'))
    const input = e as unknown as Record<string, unknown>
    // La garde anti-merge (v3.3) : dans un flow ou non, pour l'orchestrateur comme pour un sous-agent.
    if (opts.gardeMerge && (tool === 'Bash' || tool === 'PowerShell')) {
      // Un contrôle en échec refuse par prudence une commande qui parle de merge ou de push.
      const deny = await mergeCheck($, text(input.command), tool === 'PowerShell' ? 'powershell' : 'bash').catch(err => {
        avale('garde.merge')(err)
        return refusPrudent(input.command)
      })
      if (deny) return { deny }
    }
    const isVerifierCall = !!e.agentId && verifierAgents.has(e.agentId)
    // La preuve web (v3) : le navigateur du vérificateur ne sert que pendant la preuve web, et seulement sur l'origine du serveur prêt.
    if (isVerifierCall && isWebTool(tool)) {
      const flow = await read($, flowA)
      const deny = webToolDenial(tool, input, gate?.web && flow && gate.flowId === flow.id ? { etat: gate.web.etat, url: gate.web.url } : undefined)
      if (deny) return { deny }
    }
    // La preuve mobile (v3.1, option mcp) : les outils mobile-mcp du vérificateur ne servent que l'app prête sur l'appareil accordé.
    if (isVerifierCall && isMobileMcpTool(tool)) {
      const flow = await read($, flowA)
      const deny = mobileToolDenial(tool, gate?.mobile && flow && gate.flowId === flow.id ? { etat: gate.mobile.etat } : undefined)
      if (deny) return { deny }
    }
    // Le vérificateur est en lecture seule : son Bash ne passe que pour des lectures et les commandes confirmées (§8).
    if (tool === 'Bash' && isVerifierCall) {
      const command = text((e as unknown as { command?: unknown }).command)
      const confirmees = confirmedCmds()
      if (!verifierBashAllowed(command, confirmees, gate?.ref.racine, gate?.worktree)) return { deny: refusVerificateur(confirmees, gate?.worktree) }
    }
    // Une capture d'écran du vérificateur pendant la preuve web est rangée avec les sorties du flow (au mieux, jamais bloquant).
    const kept = async <R extends { deny?: unknown; isError?: boolean }>(ran: R): Promise<R> => {
      if (isVerifierCall && ran.deny === undefined && ran.isError !== true && (isScreenshotCall(tool, input) || (isMobileMcpTool(tool) && /screenshot/i.test(tool)))) await keepCapture(porteCx($), ran)
      return ran
    }
    const flow = await read($, flowA)
    const who = flow && flow.phase !== 'done' ? whoIs(flow, e.agentId) : undefined
    if (!who) return kept(await next(e))
    // Code Mode : REPL n'est que l'enveloppe du script ; chaque appel qu'il fait repasse ici sous son propre nom et tient l'activité.
    // Le suivre aussi doublerait l'historique, et la fin du premier appel interne marquerait l'acteur inactif, script encore en cours.
    if (tool === 'REPL') return kept(await next(e))
    const label = describeCall(tool, input)
    const isEdit = tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit'
    const path = isEdit ? String(input.file_path ?? input.notebook_path ?? '') : ''
    if (path) {
      const deny = await checkConflict($, path, who).catch(avale('garde.conflit'))
      if (deny) return { deny }
    }
    try {
      await setActivity($, who, { doing: label, isDoing: true, filePath: path, reason: path ? '…' : '' })
      if (who !== 'lead') {
        const now = await $.clock.now()
        await setAgent($, who, a => ({ ...a, lastActiveAt: now }))
      }
    } catch (err) {
      avale('suivi.activite')(err)
      // le suivi ne doit jamais gêner l'outil
    }

    const ran = await next(e)
    const failed = ran.deny !== undefined || ran.isError === true
    try {
      const done = failed ? `✗ ${label}` : label
      const prev = who === 'lead' ? await read($, leadA) : (await read($, flowA))?.agents.find(a => a.key === who)
      await setActivity($, who, { isDoing: false, history: [...(prev?.history ?? []), done].slice(-3) })
      // La porte déjà lancée ne vaut plus pour ce nouvel état (une lecture Bash ne change rien).
      if (!failed && (path || (tool === 'Bash' && !verifierBashAllowed(text(input.command), [])))) touchVerif(Boolean(path) || flow?.phase !== 'planning')
      if (!failed && path) {
        await markFile($, path, who, e.tool_use_id, e.agentId)
        // Hors des fichiers que le plan donne à l'agent (v3.6) : signalé une fois, repris dans le rapport.
        if (who !== 'lead') await noteScope($, who, path)
        // Un fichier du projet vient de changer : le graphe gardé est revérifié au prochain appel, pas dans 30 s (L17).
        staleGraph(cacheEtat, (await read($, flowCacheA))?.cle ?? cacheEtat.flowRef?.cle)
      }
      // La mesure du cache : ce qui est réellement lu pendant le flow, hors du chemin de l'outil.
      if (!failed && tool === 'Read' && typeof input.file_path === 'string') noteRead(fluxCx($), input.file_path, { limit: input.limit }, who)
      if (!failed && (tool === 'Grep' || tool === 'Glob')) noteToolOutput(fluxCx($), tokensOf(ran.text ?? ''))
      if (!failed && tool === 'Bash' && typeof input.command === 'string') {
        // Seule une lecture d'un fichier (cat, sed -n, head, tail) compte, à la taille de sa sortie ; toute autre commande est ignorée.
        const file = bashReadFile(input.command)
        if (file) noteRead(fluxCx($), file, { tok: tokensOf(ran.text ?? '') }, who, 'bash')
      }
      // Un agent qui tient un TodoWrite calqué sur sa liste, sans passer par l'outil step : on suit quand même.
      if (!failed && tool === 'TodoWrite' && who !== 'lead') {
        await setAgent($, who, a => {
          const tasks = a.hasReported ? undefined : applyTodos(a.tasks, input.todos)
          return tasks ? { ...a, tasks } : a
        })
      }
    } catch (err) {
      avale('suivi.todos')(err)
      // idem
    }
    // La trajectoire d'un sous-agent du flow (v3.7), hors éclaireurs et hors outils de revo-flow : une série d'échecs l'alerte.
    if (opts.papercuts && flow && who !== 'lead' && !scouts.has(e.agentId ?? '') && !horsTrajectoire(tool)) return kept(await trackTrajectoire(fluxCx($), flow, who, tool, ran, failed))
    return kept(ran)
  }).catch(($, e, next) =>
    // Un plantage du hook : l'outil passe, sauf un outil navigateur du vérificateur (la preuve web se ferme par prudence).
    e.agentId && verifierAgents.has(e.agentId) && (isWebTool(String(e.tool)) || isMobileMcpTool(String(e.tool)))
      ? { deny: 'revo-flow : le contrôle de la preuve à l’exécution a échoué ; outil navigateur ou mobile refusé par prudence, réessaie.' }
      : next(e),
  )

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) await update($, limits, () => e.rateLimits.map(l => ({ ...l })))
    if (e.changed.includes('context')) await update($, contextA, () => contextOf(e.context))
    if (e.changed.includes('cost') && e.cost) {
      const usd = e.cost.usd
      await update($, sessionCostA, () => usd)
    }
    return next(e)
  })

  // Après une compaction de la conversation principale, en plein flow : le résumé peut perdre le rôle
  // d'orchestrateur et l'état des agents ; on les rajoute en fin de conversation, comme un message de l'utilisateur.
  // precompute n'installe rien : la compaction qui reprendra ce résultat repassera par ici.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || e.trigger === 'precompute' || !r.messages) return r
    const flow = await read($, flowA)
    if (!flow || flow.phase === 'done') return r
    const recap = flowRecap(flow, opts.cache ? cacheRecap({ cache: cacheEtat, opts }, await read($, flowCacheA)) : false, opts.verif !== 'off')
    return { ...r, messages: [...r.messages, { role: 'user' as const, text: recap, toolUses: [] }] }
  })

  // Fermé par la croix ou Échap : on ne le rouvre plus tout seul pendant ce flow.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await setFlow($, f => ({ ...f, isPaneClosed: true }))
    return next(e)
  })

  // La barre dans le chat : les étapes de l'orchestrateur et l'avancement global, seulement pendant un flow.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !(await read($, flowA))) return next(e)
    const d = await viewData($)
    if (e.surface === 'desktop' || e.surface === 'vscode') {
      return DesktopBand($.ui.resolve(e) as unknown as Elements['desktop'], d, pixels(e.props.bodyColumns)) ?? next(e)
    }
    if (e.surface === 'mobile') return MobileBand($.ui.resolve(e) as unknown as Elements['mobile'], d, pixels(e.props.bodyColumns)) ?? next(e)
    if (e.surface === 'terminal') return TerminalBand($.ui.resolve(e) as unknown as Elements['terminal'], d, e.props.bodyColumns || 100) ?? next(e)
    return next(e)
  })

  // Le panneau : l'orchestrateur et chaque sous-agent avec sa propre barre, les fichiers, la consommation.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const d = await viewData($)
    const actions = paneActions($)
    if (e.surface === 'desktop' || e.surface === 'vscode') {
      return DesktopPane($.ui.resolve(e) as unknown as Elements['desktop'], d, actions, e.props.bodyColumns)
    }
    if (e.surface === 'mobile') return MobilePane($.ui.resolve(e) as unknown as Elements['mobile'], d, actions, e.props.bodyColumns)
    if (e.surface === 'terminal') return TerminalPane($.ui.resolve(e) as unknown as Elements['terminal'], d, actions)
    return next(e)
  })

  // La ligne de fin de tour (« Baked for 3s ») : durée, tokens et coût du dernier tour de l'orchestrateur.
  // Elle n'a pas d'identifiant de tour : seule celle dont la durée est celle du dernier tour est remplacée,
  // les lignes des tours précédents restent celles du moteur.
  on('ui.render', { component: 'TurnDuration' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const lastTurn = await read($, lastTurnA)
    if (!lastTurn || lastTurn.isLive || Math.abs(lastTurn.durationMs - e.props.durationMs) > 1500) return next(e)
    const d = await viewData($)
    const props = { word: e.props.word, durationMs: e.props.durationMs }
    return TerminalTurnLine($.ui.resolve(e) as unknown as Elements['terminal'], d, props) ?? next(e)
  })
}
