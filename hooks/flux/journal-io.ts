// Ce que le flow laisse sur le disque et dans le store : le journal des flows (/revo-flow historique), le plan.md avec son budget et
// le rapport de fin de flow. Pas de `$` ici : register.tsx passe un JournalCx (fluxCx).
import type { CoffreJournal, Entry, Flow, FlowAgent, FlowBudget, GardeJournal, Lead } from '../../types'
import type { CoffreBilan } from '../../types/coffre'
import type { CacheStats } from '../../types/cache'
import type { VerifJournal } from '../../types/verif'
import { budgetOfFlow, budgetPlanLine, ceilingOf, estimate, flowBudget, flowCost } from '../budget'
import { addToJournal, dayKey, journalOf, planMarkdown, slug, total, type JournalEntry, type PlanInput } from '../lib'
import type { GitFlow } from '../livraison'
import { rapportMarkdown } from '../rapport'
import { normalizePath, type StoreSimple } from '../cache/store'
import type { Avale } from '../erreurs'
import type { Gate } from '../verif/porte-base'
import { mobileView } from '../verif/mobile-flux'
import { webView } from '../verif/web-flux'
import type { Papercut } from '../papercut'
import { cheminAffiche } from '../worktree'
import { gardeJournal } from './garde-io'
import { flowPapercutsOf, papercutFields, trajectoiresOf, type PapercutsEtat } from './papercuts-io'


/** Ce que le journal, le plan et le rapport demandent au moteur et à l'état de register.tsx ; les méthodes ne lèvent que comme $. */
export type JournalCx = {
  store: Pick<StoreSimple, 'get' | 'set'>
  fs: { write(path: string, text: string): Promise<void> }
  now(): Promise<number>
  /** Le dossier personnel de l'utilisateur, s'il est connu. */
  home(): Promise<string | undefined>
  entrees(): Promise<Entry[]>
  /** Les stats du cache telles que les vues les affichent. */
  lireStats(): Promise<CacheStats | null>
  leadModel(): Promise<string>
  setFlow(change: (f: Flow) => Flow): Promise<unknown>
  /** La racine du projet du flow : celle de la porte, du cache, sinon du dépôt de la session. */
  projectRoot(): Promise<string | undefined>
  /** Ce que git disait à la fin du flow (relevé par finishFlow) ; null : git indisponible. Absent : la liste des outils, sans mention. */
  etatGit?(flowId: string): Promise<GitFlow>
  papercuts: PapercutsEtat
  /** La version de revo-flow (plugin.json) pour le bloc revo-flow:bilan du rapport (v3.13) ; undefined si illisible. */
  version?(): Promise<string | undefined>
  /** Garde la trace d'une erreur avalée par un `.catch` (doctor la montre) ; rend undefined, ou le repli. */
  avale: Avale
  opts: { papercuts: boolean; budget: string; garde?: string }
}

/** Le journal des flows (store du plugin), les plus récents d'abord. */
export const JOURNAL_KEY = 'journal'

/** « 2026-11-28 14:05 » : le jour et l'heure locale d'un horodatage. */
function dateLine(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${dayKey(d)} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Ajoute le flow fini au journal : durée, coût et sort de chaque agent, et la vérification, pour /revo-flow historique. */
export async function journalize(
  cx: JournalCx,
  flow: Flow,
  lead: Lead,
  files: number,
  verifP: Promise<VerifJournal | undefined> = Promise.resolve(undefined),
  coffreP: Promise<CoffreBilan | undefined> = Promise.resolve(undefined),
) {
  // Lu avant d'attendre la vérification : un flow suivant peut démarrer pendant.
  const papercuts = papercutFields(cx, flow)
  const entry: JournalEntry = {
    id: flow.id,
    title: flow.title,
    project: flow.project,
    branch: flow.branch,
    startedAt: flow.startedAt,
    durationMs: (flow.endedAt ?? flow.startedAt) - flow.startedAt,
    isStopped: flow.isStopped === true,
    files,
    lead: { modelId: lead.modelId, costUsd: lead.costUsd, tokens: total(lead.tokens) },
    agents: flow.agents.map(agentJournal),
  }
  const verif = await verifP.catch(() => undefined)
  const prev = await cx.store.get(JOURNAL_KEY)
  const coffre = coffreField(await coffreP.catch(() => undefined))
  await cx.store.set(JOURNAL_KEY, addToJournal(prev, { ...entry, ...(verif ? { verif } : {}), ...budgetFields(flow, lead), ...papercuts, ...legerField(flow), ...gardeField(cx, flow), ...coffre }))
}

/** Le coffre dans le journal (v3.9) : notes servies, tokens injectés, note écrite (null : non écrite) ; absent sans coffre. */
export function coffreField(b: CoffreBilan | undefined): { coffre?: CoffreJournal } {
  return b ? { coffre: { servies: b.servies.length, injecte: b.injecte, ecrite: b.ecrite ?? null } } : {}
}

/** Le chemin du rapport d'un flow : ~/.claude/revo-flow/rapports/<titre>.md ; undefined sans dossier personnel. La note de flow le cite. */
export function cheminRapport(home: string | undefined, flow: Pick<Flow, 'title'>): string | undefined {
  if (!home) return undefined
  return `${normalizePath(home)}/.claude/revo-flow/rapports/${slug(flow.title) || 'rapport'}.md`
}

/** Un agent dans le journal : modèle, effort, sort, coût, tokens, lancements et durée (0 s'il n'a pas commencé et fini). */
function agentJournal(a: FlowAgent): JournalEntry['agents'][number] {
  return {
    name: a.name,
    model: a.model,
    effort: a.effort,
    status: a.status,
    costUsd: a.costUsd,
    tokens: total(a.tokens),
    attempts: a.attempts ?? 1,
    durationMs: a.startedAt !== undefined && a.endedAt !== undefined ? a.endedAt - a.startedAt : 0,
  }
}

/** Le mode léger dans le journal : présent seulement pour un flow léger. */
const legerField = (flow: Flow): Pick<JournalEntry, 'leger'> => (flow.leger ? { leger: true } : {})

/** La garde dans le journal (v3.10) : appels signalés et refus par famille ; absente avec l'option garde à off. */
const gardeField = (cx: JournalCx, flow: Flow): { garde?: GardeJournal } => (cx.opts.garde === 'off' ? {} : { garde: gardeJournal(flow.garde) })

/** Le budget du flow pour le journal (v3.6) : estimé, plafond, réel, atteint ; et le motif d'un arrêt sur le plafond. */
function budgetFields(flow: Flow, lead: Lead): Pick<JournalEntry, 'budget' | 'motif'> {
  return {
    ...(flow.budget ? { budget: budgetOfFlow(flow.budget, flowCost(flow, lead)) } : {}),
    ...(flow.arret ? { motif: flow.arret } : {}),
  }
}

/** Le plan en markdown, à côté des graphes : ~/.claude/revo-flow/plans/<titre>.md, réécrit à chaque nouveau plan ; avec la ligne du budget. */
export async function writePlanFile(cx: JournalCx, plan: PlanInput, flow: Flow, budget?: string): Promise<string | undefined> {
  const home = await cx.home()
  if (!home) return undefined
  const date = dateLine(new Date(await cx.now()))
  const path = `${normalizePath(home)}/.claude/revo-flow/plans/${slug(plan.title) || 'plan'}.md`
  await cx.fs.write(path, planMarkdown(plan, { request: flow.request, project: flow.project, branch: flow.branch, date, ...(budget ? { budget } : {}) }))
  return path
}

/**
 * Le budget d'un plan (v3.6) : l'estimation tirée du journal des flows (sinon les valeurs par défaut), le plafond que l'option en tire
 * (auto : 2 × l'estimation ; un nombre : ce plafond en euros ; off : rien), et la ligne du dialogue de validation et du plan.md.
 */
export async function planBudget(cx: JournalCx, plan: PlanInput): Promise<{ budget: FlowBudget | undefined; line: string | undefined }> {
  if (cx.opts.budget === 'off') return { budget: undefined, line: undefined }
  // Le modèle de la session : l'orchestrateur est estimé sur les flows du journal menés par la même famille de modèle.
  const leadModel = await cx.leadModel()
  const est = estimate(plan, journalOf(await cx.store.get(JOURNAL_KEY)), leadModel)
  const plafond = ceilingOf(est.usd, cx.opts.budget)
  return { budget: flowBudget(est, plafond), line: budgetPlanLine(est, plafond) }
}

/** Ce que le rapport reçoit de la porte : résultat, critères, verdicts, revue d'architecture, preuves web et mobile. */
function rapportPorte(g: Gate | undefined) {
  return {
    porte: g ? { resultat: g.dernier, accepte: g.accepte, gelesModifies: g.gelesModifies } : undefined,
    criteres: g?.criteres,
    verdicts: g?.verdicts,
    ...(g?.archi || g?.archiPassee ? { archi: { verdict: g.archiPassee ? ('passee' as const) : g.archi!.verdict, ...(g.archi ? { preuve: g.archi.preuve } : {}) } } : {}),
    ...(g?.web ? { web: webView(g) } : {}),
    ...(g?.mobile ? { mobile: mobileView(g) } : {}),
  }
}

/**
 * Le rapport de flow (rapportMarkdown) à côté des plans : ~/.claude/revo-flow/rapports/<titre>.md, écrit une fois la vérification connue.
 * Un flow arrêté n'a pas de rapport, sauf arrêté par le budget (le dossier est écrit quand même) ; le chemin est gardé dans le flow
 * (rapportFile) pour le bouton « rapport.md ». Avec un coffre, la section « Coffre » attend son bilan (coffreP : la note de flow écrite).
 */
export async function writeRapport(
  cx: JournalCx,
  flow: Flow,
  lead: Lead,
  verifP: Promise<VerifJournal | undefined>,
  g: Gate | undefined,
  coffreP: Promise<CoffreBilan | undefined> = Promise.resolve(undefined),
): Promise<string | undefined> {
  if (flow.isStopped && flow.arret !== 'budget') return undefined
  // Les papercuts et la trajectoire du flow (v3.7), lus avant d'attendre : un flow suivant peut démarrer pendant la vérification.
  const papercuts = papercutsRapport(cx, flow)
  const path = cheminRapport(await cx.home(), flow)
  if (!path) return undefined
  const verif = await verifP.catch(() => undefined)
  const date = dateLine(new Date(await finDe(cx, flow)))
  const text = rapportMarkdown({
    flow,
    lead,
    entries: await cx.entrees(),
    date,
    verif,
    ...rapportPorte(g),
    cache: (await cx.lireStats())?.flow,
    ...(await rapportExtras(cx, flow, lead, g)),
    ...(await gitDuRapport(cx, flow)),
    ...papercuts,
    coffre: await coffreP.catch(() => undefined),
    ...(await versionDuRapport(cx)),
  })
  await cx.fs.write(path, text)
  await gardeRapport(cx, flow.id, path)
  return path
}

/** La version de revo-flow pour le rapport ; rien si le contexte ne sait pas la lire ou si plugin.json est illisible. */
async function versionDuRapport(cx: JournalCx): Promise<{ version?: string }> {
  const version = await cx.version?.().catch(cx.avale('rapport.version'))
  return version ? { version } : {}
}

/** L'heure de fin du flow, sinon maintenant. */
async function finDe(cx: JournalCx, flow: Flow): Promise<number> {
  return flow.endedAt ?? (await cx.now())
}

/** Le chemin du rapport gardé dans le flow (rapportFile), pour le bouton « rapport.md ». */
async function gardeRapport(cx: JournalCx, flowId: string, path: string): Promise<void> {
  await cx.setFlow(f => (f.id === flowId ? { ...f, rapportFile: path } : f))
}

/** Les papercuts et la trajectoire du flow pour le rapport ; rien avec l'option papercuts à off. */
function papercutsRapport(cx: JournalCx, flow: Flow): { papercuts?: Papercut[]; trajectoires?: ReturnType<typeof trajectoiresOf> } {
  return cx.opts.papercuts ? { papercuts: flowPapercutsOf(cx.papercuts, flow), trajectoires: trajectoiresOf(cx.papercuts, flow) } : {}
}

/** L'état git de la fin du flow pour le rapport (fichiers modifiés selon git) ; rien quand le contexte ne sait pas le lire. */
async function gitDuRapport(cx: JournalCx, flow: Flow): Promise<{ git?: GitFlow }> {
  const git = await cx.etatGit?.(flow.id)
  return git === undefined ? {} : { git }
}

/**
 * Ce que le rapport reçoit en plus (v3.6) : les fichiers touchés hors du plan, le budget, la racine du dépôt (fichiers hors dépôt
 * écartés), ou le worktree voisin où le flow a écrit (v3.15).
 */
async function rapportExtras(
  cx: JournalCx,
  flow: Flow,
  lead: Lead,
  g?: Gate,
): Promise<{ horsPlan?: { agent: string; fichiers: string[] }[]; budget?: ReturnType<typeof budgetOfFlow>; racine?: string; worktree?: string }> {
  const horsPlan = flow.agents.filter(a => a.horsPlan?.length).map(a => ({ agent: a.name, fichiers: a.horsPlan! }))
  return {
    ...(horsPlan.length ? { horsPlan } : {}),
    ...(flow.budget ? { budget: budgetOfFlow(flow.budget, flowCost(flow, lead)) } : {}),
    ...(await racineDuRapport(cx, g)),
  }
}

/** La racine du rapport : le worktree voisin adopté par la porte (et son chemin affiché), sinon la racine du projet. */
async function racineDuRapport(cx: JournalCx, g: Gate | undefined): Promise<{ racine?: string; worktree?: string }> {
  if (g?.worktree) return { racine: g.worktree, worktree: cheminAffiche(g.ref.racine, g.worktree) }
  const racine = await cx.projectRoot()
  return racine ? { racine } : {}
}
