// La commande `/revo-flow cache …` (alias `graphe`) et les sous-agents qui construisent les fiches. Pas de `$` ici : register.tsx
// passe un CommandeCx (fluxCx), comme pour le cache côté flow (flux.ts).
import type { EngineInterface } from 'claude-code'

import type { Feature, Graph } from '../../types/cache'
import { CACHE_TOOL, PLUGIN, euros, modelLabel, slug } from '../lib'
import { plural } from '../util'
import { candidatesText, computeStats, featureText, graphText, matchRequest, searchText } from './graph'
import { BUILDER, INDEXER, INDEXER_PROMPT, findFeature, graphOf, keepGraph, refreshStats, type CacheCx } from './flux'
import { buildMechanical, deleteGraph, listGraphs, loadGraph, resolveProject, saveGraph, type ProjectRef } from './store'

type $ = EngineInterface

/** Ce que la commande cache demande en plus du cache côté flow. */
export type CommandeCx = CacheCx & {
  /** Déplie la section « Cache » du panneau. */
  ouvreCache(): Promise<unknown>
  openPane(): Promise<{ isPlaced: boolean }>
  toast: $['ui']['toast']
  notify(text: string): Promise<void>
  lanceAgent: $['agent']['spawn']
  agents: $['agent']['list']
  agentFini(status: string): boolean
  /** Déclare l'outil cache (il ne l'est qu'à la demande) ; jamais d'exception. */
  registerCacheTool(): Promise<void>
  watchAgents(): void
}

/** Coût estimé d'une fiche construite : tokens de la candidate × 2,5 $/M (écriture de cache Sonnet) + 0,05 $. */
const buildUsd = (tok: number) => (tok * 2.5) / 1_000_000 + 0.05
/** Taille supposée d'une feature dont on ne connaît pas les fichiers. */
const UNKNOWN_TOK = 30_000

/** Confirmation par dialogue ; sans personne à qui demander, `fallback` ; dialogue fermé : non. */
const confirm = (cx: CacheCx, question: string, yes: string, no: string, fallback: boolean) =>
  cx.askOr(question, [yes, no], { headless: fallback ? yes : no, dismissed: no }).then(a => a === yes)

const NO_PROJECT = 'revo-flow cache : pas de projet git ici. /revo-flow cache <projet> pour un autre projet.'

/**
 * `/revo-flow cache …` (alias `graphe`). Grammaire stricte : seul, un projet connu, build, clear, ou au plus
 * 3 mots-clés ; sinon rien, et c'est une demande ordinaire (« cache le bouton panier en ES »).
 */
export async function cacheCommand(cx: CommandeCx, word: string, rest: string): Promise<{ text: string } | undefined> {
  const words = rest ? rest.split(/\s+/) : []
  const head = (words[0] ?? '').toLowerCase()
  if (words.length === 0) return showGraph(cx, undefined)
  if (head === 'build') return buildCommand(cx, words.slice(1))
  if (head === 'clear') return clearCommand(cx, words.slice(1).join(' '))
  if (words.length === 1) {
    const ref = await knownProject(cx, rest)
    if (ref) return showGraph(cx, ref)
  }
  if (words.length <= 3 || word === 'graphe') return searchCommand(cx, rest)
  return undefined
}

/** Un projet connu : un graphe déjà construit, ou un dossier de projet dont le nom est exactement celui-là. */
async function knownProject(cx: CacheCx, name: string): Promise<ProjectRef | undefined> {
  const s = slug(name.split(/[\\/]/).pop() ?? name)
  const known = (await listGraphs(cx.io).catch(cx.avale('cache.liste', []))).some(g => g.cle === name || slug(g.cle) === slug(name))
  const ref = await resolveProject(cx.io, name).catch(cx.avale('cache.projet'))
  if (!ref) return undefined
  return known || ref.cle === name || slug(ref.nom) === s || ref.racine === name ? ref : undefined
}

async function showGraph(cx: CommandeCx, target: ProjectRef | undefined) {
  const ref = target ?? (await resolveProject(cx.io).catch(cx.avale('cache.projet')))
  if (!ref) return { text: NO_PROJECT }
  const graph = await graphOf(cx, ref, { build: true })
  if (!graph) return { text: `revo-flow cache : le graphe de ${ref.nom} n’a pas pu être construit (git requis).` }
  cx.cache.shownRef = ref
  const fc = await cx.lireFlowCache()
  const stats = computeStats(graph, fc?.cle === ref.cle ? fc : null, ref.nom)
  const build = cx.cache.lastBuild
  await cx.majStats(() => (stats && build ? { ...stats, build } : stats))
  await cx.ouvreCache()
  let isShown = false
  try {
    isShown = (await cx.openPane()).isPlaced
  } catch {
    // sans panneau, le texte suffit
  }
  const head = `revo-flow cache · ${graph.projet.nom} : ${plural(Object.keys(graph.fichiers).length, 'fichier')}, ${plural(Object.keys(graph.features).length, 'fiche')}${isShown ? ' · détail dans le panneau' : ''}`
  return { text: `${head}\n\n${graphText(graph, stats)}` }
}

async function searchCommand(cx: CacheCx, q: string) {
  const ref = await resolveProject(cx.io).catch(cx.avale('cache.projet'))
  if (!ref) return { text: NO_PROJECT }
  const graph = await graphOf(cx, ref, { build: true })
  if (!graph) return { text: `revo-flow cache : le graphe de ${ref.nom} n’a pas pu être construit (git requis).` }
  const m = matchRequest(graph, q)
  const f = m ? graph.features[m.id] : undefined
  return { text: [searchText(graph, q), ...(f ? ['', featureText(graph, f)] : [])].join('\n') }
}

/** `clear <feature>` : la fiche supprimée après confirmation (sans confirmation possible, rien n'est supprimé). */
async function clearFeature(cx: CacheCx, ref: ProjectRef, graph: Graph, feature: string) {
  const f = findFeature(graph, feature)
  if (!f) return { text: `revo-flow cache : pas de fiche « ${feature} » dans ${ref.nom}.` }
  if (!(await confirm(cx, `Supprimer la fiche « ${f.titre} » du cache de ${ref.nom} ?`, 'Supprimer', 'Garder', false))) {
    return { text: 'revo-flow cache : rien n’a été supprimé.' }
  }
  const { [f.id]: _gone, ...rest } = graph.features
  keepGraph(cx, await saveGraph(cx.io, { ...graph, features: rest }), await cx.now())
  await refreshStats(cx)
  return { text: `revo-flow cache : fiche « ${f.titre} » supprimée de ${ref.nom}.` }
}

async function clearCommand(cx: CacheCx, feature: string) {
  const ref = await resolveProject(cx.io).catch(cx.avale('cache.projet'))
  if (!ref) return { text: NO_PROJECT }
  const graph = cx.cache.graphCache.get(ref.cle)?.graph ?? (await loadGraph(cx.io, ref).catch(cx.avale('cache.graphe', null)))
  if (!graph) return { text: `revo-flow cache : aucun graphe pour ${ref.nom}, rien à supprimer.` }
  if (feature) return clearFeature(cx, ref, graph, feature)
  const n = Object.keys(graph.features).length
  if (!(await confirm(cx, `Supprimer tout le cache de ${ref.nom} (graphe et ${plural(n, 'fiche')}) ?`, 'Supprimer', 'Garder', false))) {
    return { text: 'revo-flow cache : rien n’a été supprimé.' }
  }
  await deleteGraph(cx.io, ref.cle)
  cx.cache.graphCache.delete(ref.cle)
  await refreshStats(cx)
  return { text: `revo-flow cache : cache de ${ref.nom} supprimé (graphe et ${plural(n, 'fiche')}).` }
}

/** La taille d'une feature connue : la somme des tokens de ses fichiers. */
function featureTok(graph: Graph, f: Feature | undefined): number | undefined {
  if (!f) return undefined
  const sizes = f.fichiers.map(x => (graph.fichiers[x.p] as { tok?: unknown } | undefined)?.tok)
  const sum = sizes.reduce<number>((a, t) => a + (typeof t === 'number' ? t : 0), 0)
  return sum > 0 ? sum : undefined
}

/** `cache build` seul : la couche mécanique, puis les candidates. */
async function buildMechanicalCommand(cx: CacheCx, ref: ProjectRef) {
  const now = await cx.now()
  const prev = cx.cache.graphCache.get(ref.cle)?.graph ?? (await loadGraph(cx.io, ref).catch(cx.avale('cache.graphe', null))) ?? undefined
  const graph = keepGraph(cx, await saveGraph(cx.io, await buildMechanical(cx.io, ref, prev)), now)
  cx.cache.shownRef = ref
  await refreshStats(cx)
  return {
    text: `revo-flow cache · ${ref.nom} : couche mécanique construite (${plural(Object.keys(graph.fichiers).length, 'fichier')}).\n\n${candidatesText(graph)}\n\n/revo-flow cache build <feature> | --top N | --tout : écrire les fiches (sous-agent en arrière-plan).`,
  }
}

/** Les fiches à construire : `--top N` (les plus commitées), `--tout`, ou une feature nommée. */
function buildTargets(graph: Graph, args: string[]): { id: string; tok: number }[] {
  const flag = (args[0] ?? '').toLowerCase()
  const ranked = [...graph.candidates].sort((a, b) => b.commits - a.commits)
  if (flag === '--top') return ranked.slice(0, Math.min(20, Math.max(1, Math.round(Number(args[1]) || 5)))).map(t => ({ id: t.id, tok: t.tok }))
  if (flag === '--tout') return ranked.map(t => ({ id: t.id, tok: t.tok }))
  const name = args.join(' ')
  const c = graph.candidates.find(x => x.id === name || slug(x.id) === slug(name))
  const f = findFeature(graph, name)
  return [{ id: c?.id ?? f?.id ?? slug(name), tok: c?.tok ?? featureTok(graph, f) ?? UNKNOWN_TOK }]
}

/**
 * `cache build` : la couche mécanique, puis les candidates et leur coût. `build <feature>`, `--top N`, `--tout` :
 * un sous-agent en arrière-plan écrit les fiches, après confirmation du coût estimé.
 */
async function buildCommand(cx: CommandeCx, args: string[]) {
  const ref = await resolveProject(cx.io).catch(cx.avale('cache.projet'))
  if (!ref) return { text: NO_PROJECT }
  if (args.length === 0) return buildMechanicalCommand(cx, ref)
  const graph = await graphOf(cx, ref, { build: true })
  if (!graph) return { text: `revo-flow cache : le graphe de ${ref.nom} n’a pas pu être construit (git requis).` }
  const targets = buildTargets(graph, args)
  if (targets.length === 0) return { text: `revo-flow cache : aucune candidate à construire pour ${ref.nom}.` }
  const usd = targets.reduce((sum, t) => sum + buildUsd(t.tok), 0)
  const what = targets.length === 1 ? `la fiche « ${targets[0]!.id} »` : `${targets.length} fiches (${targets.map(t => t.id).join(', ')})`
  const warn = (args[0] ?? '').toLowerCase() === '--tout' ? ' --tout est déconseillé : une partie des fiches ne servira jamais.' : ''
  // Sans personne à qui demander, la commande vaut accord : c'est l'utilisateur qui l'a tapée.
  if (!(await confirm(cx, `Construire ${what} pour ${ref.nom} : ≈ ${euros(usd)} (sous-agent en arrière-plan).${warn} Lancer ?`, 'Construire', 'Annuler', true))) {
    return { text: 'revo-flow cache : construction annulée.' }
  }
  return spawnBuilder(cx, ref, targets, usd)
}

/** La consigne du sous-agent de construction. */
function builderTask(ref: ProjectRef, targets: { id: string; tok: number }[]): string {
  const ids = targets.map(t => t.id)
  const list = targets.map(t => `- ${t.id} (≈ ${Math.round(t.tok / 1000)}k tokens)`).join('\n')
  return [
    targets.length === 1
      ? `Construis la fiche de la feature « ${ids[0]} » du projet « ${ref.nom} » pour le cache revo-flow.`
      : `Construis les fiches de ces features du projet « ${ref.nom} » pour le cache revo-flow, l'une après l'autre :\n${list}`,
    `Racine du projet : ${ref.racine} (les chemins du cache y sont relatifs). Passe projet = "${ref.racine}" à chaque appel de ${CACHE_TOOL}.`,
  ].join('\n')
}

async function spawnBuilder(cx: CommandeCx, ref: ProjectRef, targets: { id: string; tok: number }[], usd: number) {
  // L'outil n'est déclaré qu'à la demande (premier flow ou build) : l'agent de construction en a besoin.
  await cx.registerCacheTool()
  const ids = targets.map(t => t.id)
  const task = builderTask(ref, targets)
  const small = targets.every(t => t.tok < 10_000)
  const hasIndexer = cx.cache.hasIndexer
  const r = await cx.lanceAgent({
    prompt: hasIndexer ? task : `${INDEXER_PROMPT}\n\n${task}`,
    description: `${BUILDER} ${ids.join(' ')}`.slice(0, 80),
    subagentType: hasIndexer ? `${PLUGIN}:${INDEXER}` : 'general-purpose',
    model: small ? 'haiku' : 'sonnet',
  })
  if (r.deny !== undefined) return { text: `revo-flow cache : le sous-agent n’a pas pu partir (${r.deny}).` }
  // Sans agentId (un hook a répondu sans lancer de boucle), rien à suivre : la fiche arrivera quand même par l'outil.
  if (r.agentId) cx.cache.builders.set(r.agentId, { features: ids, cle: ref.cle, nom: ref.nom, model: r.model, tokens: 0, costUsd: 0, learned: [] })
  cx.cache.lastBuild = { feature: ids.join(', '), tokens: 0, costUsd: 0 }
  cx.cache.shownRef = ref
  await refreshStats(cx)
  cx.watchAgents()
  return {
    text: `revo-flow cache : construction de ${ids.length === 1 ? `« ${ids[0]} »` : plural(ids.length, 'fiche')} lancée en arrière-plan (${modelLabel(r.model)}, ≈ ${euros(usd)}). Une notification suivra.`,
  }
}

/** Le message de fin d'un sous-agent de construction : les fiches apprises, ou l'échec. */
function builderEndText(nom: string, learned: string[], failed: boolean): string {
  const n = learned.length
  if (failed) return `cache ${nom} : construction en échec${n ? ` (${plural(n, 'fiche')} apprise${n > 1 ? 's' : ''} avant)` : ''}`
  if (n) return `cache ${nom} : fiche${n > 1 ? 's' : ''} « ${learned.join(' », « ')} » apprise${n > 1 ? 's' : ''}`
  return `cache ${nom} : construction finie sans fiche apprise`
}

/** Un sous-agent de construction a fini : notification avec les fiches apprises. */
async function endBuilder(cx: CommandeCx, agentId: string, failed: boolean) {
  const b = cx.cache.builders.get(agentId)
  if (!b) return
  cx.cache.builders.delete(agentId)
  const msg = builderEndText(b.nom, b.learned, failed)
  cx.toast(msg)
  await cx.notify(msg)
  await refreshStats(cx)
}

/** L'état réel des sous-agents de construction : fini quand Claude Code le dit, ou quand il a quitté la liste. */
export async function syncBuilders(cx: CommandeCx) {
  const builders = cx.cache.builders
  if (builders.size === 0) return
  const list = await cx.agents()
  for (const id of [...builders.keys()]) {
    const info = list.find(x => x.id === id)
    if (!info || cx.agentFini(info.status)) await endBuilder(cx, id, info !== undefined && info.status !== 'completed')
  }
}
