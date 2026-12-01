// Le cache projet côté flow : graphes gardés en mémoire, outil cache, brief du lancement, mesure des lectures, fiche du filet et
// journal du graphe en fin de flow. Pas de `$` ici : le moteur ne suit `$` que dans le fichier qui le reçoit, jamais à travers un
// import. register.tsx construit un CacheCx (fluxCx) dont chaque méthode appelle $ ou lit l'état du module, et garde l'état
// (CacheEtat, créé par creeCacheEtat) pour que sa durée de vie reste celle de register.tsx.
import type { EngineInterface } from 'claude-code'

import type { Entry, Flow, FlowAgent } from '../../types'
import type { AgentInfo, CacheHit, CacheStats, DiffEntry, Feature, FlowCache, Graph, LearnContext, LearnInput, PerimeEntry } from '../../types/cache'
import type { ProjetVerif, VerifJournal } from '../../types/verif'
import { CACHE_TOOL, slug, type AgentCache } from '../lib'
import { plural, relTo, text, texts } from '../util'
import type { Avale } from '../erreurs'
import {
  agentExtract,
  autoFiche,
  briefText,
  candidatesText,
  completeFiche,
  computeStats,
  diffText,
  extractFiles,
  featureText,
  freshness,
  isDraft,
  learn,
  matchZone,
  neighborHits,
  neighborsText,
  parseRerank,
  perimeOf,
  recordUsage as recordCacheUsage,
  refreshFiles,
  rerankPrompt,
  resolveKey,
  sameHash,
  searchHits,
  searchText,
  servedFiles,
  servedSubset,
  tokensOf,
} from './graph'
import { buildMechanical, diffSince, fileTokens, isOutdated, loadGraph, refreshGraph, resolveProject, saveGraph, withDrift, type Io, type ProjectRef } from './store'

type $ = EngineInterface

/** Le préfixe de description des sous-agents qui construisent des fiches : exemptés du plan, hors flow. */
export const BUILDER = 'revo-flow-cache'
/** Le type d'agent enregistré pour construire les fiches : `revo-flow:cache-indexer`. */
export const INDEXER = 'cache-indexer'
/** Un rafraîchissement du graphe (hash git) au plus toutes les 30 s. */
const REFRESH_MS = 30_000

export const INDEXER_PROMPT = `Tu construis des fiches de features pour le cache revo-flow d'un projet. La tâche donne la ou les features, le projet et sa racine.
Pour chaque feature :
1. Trouve ses fichiers : outil ${CACHE_TOOL} action « chercher » (requete = l'identifiant ou ses mots-clés, projet = la racine donnée).
2. Lis ces fichiers et leurs voisins utiles (action « voisins », chemin relatif à la racine) avec Read, Grep et Glob, sans rien modifier.
3. Appelle ${CACHE_TOOL} action « apprendre » (avec projet) : feature (identifiant court), titre, alias (les mots qu'un développeur emploierait), resume (600 caractères au plus), flux (les étapes, dans l'ordre), entrees (points d'entrée : routes, pages, mutations), fichiers avec leur rôle (coeur, ui, store, service, test, doc, peripherique…), pieges, deps (autres features).
Ne cite que des fichiers qui existent. Découpe une feature de plus de 40k tokens en sous-features, une fiche chacune.
Termine par une ligne par fiche apprise.`

/** Les sous-agents qui construisent des fiches, par agentId : leur consommation et ce qu'ils ont appris. */
export type Builder = { features: string[]; cle: string; nom: string; model: string; tokens: number; costUsd: number; learned: string[] }

/** L'état du cache tenu par register.tsx (une instance par chargement du module). */
export type CacheEtat = {
  /** Les graphes déjà lus, par projet : on ne relit ni ne rafraîchit le fichier à chaque appel. */
  graphCache: Map<string, { cle: string; graph: Graph; refreshedAt: number }>
  /** Le projet du flow courant : sa racine rend relatifs les chemins lus. */
  flowRef?: ProjectRef
  /** Le projet montré par la dernière commande cache, pour les vues hors flow. */
  shownRef?: ProjectRef
  /** Les fiches apprises par l'outil pendant le flow courant : sans elles, une fiche auto sert de filet. */
  learned: { flowId: string; features: string[] }
  /** Ce que la notification de fin de flow dit du cache : « fiche x apprise » ou « fiche auto x ». */
  endNote: string
  builders: Map<string, Builder>
  /** Le dernier build lancé : sa ligne de coût dans les vues. */
  lastBuild?: CacheStats['build']
  /** `revo-flow:cache-indexer` a pu être enregistré ; sinon repli sur general-purpose avec le prompt complet. */
  hasIndexer: boolean
}

export const creeCacheEtat = (): CacheEtat => ({ graphCache: new Map(), learned: { flowId: '', features: [] }, endNote: '', builders: new Map(), hasIndexer: false })

/** Ce que le cache demande au moteur et à l'état de register.tsx ; les méthodes ne lèvent que comme $. */
export type CacheCx = {
  io: Io
  cache: CacheEtat
  opts: { cache: boolean }
  now(): Promise<number>
  after: $['clock']['after']
  flow(): Promise<Flow | null>
  entrees(): Promise<Entry[]>
  /** Le modèle de l'orchestrateur tel que le flow l'a noté ('' s'il est inconnu). */
  leadModel(): Promise<string>
  sessionModel(): Promise<string>
  lireFlowCache(): Promise<FlowCache | null>
  majFlowCache(change: (fc: FlowCache | null) => FlowCache | null): Promise<unknown>
  majStats(change: (s: CacheStats | null) => CacheStats | null): Promise<unknown>
  complete: $['model']['complete']
  askOr(question: string, options: string[], fallback: { headless: string; dismissed: string }): Promise<string>
  whoIs(flow: Flow, agentId: string | undefined): string | undefined
  /** Garde la trace d'une erreur avalée par un `.catch` (doctor la montre) ; rend undefined, ou le repli. */
  avale: Avale
}

const frac = (n: number) => n.toFixed(2).replace('.', ',')

export function keepGraph(cx: { cache: CacheEtat }, graph: Graph, now: number) {
  cx.cache.graphCache.set(graph.projet.cle, { cle: graph.projet.cle, graph, refreshedAt: now })
  return graph
}

/** Un fichier vient d'être modifié dans le projet : le graphe gardé sera revérifié par hash au prochain appel, sans attendre REFRESH_MS (L17). */
export function staleGraph(etat: CacheEtat, cle: string | undefined) {
  const held = cle ? etat.graphCache.get(cle) : undefined
  if (held) held.refreshedAt = 0
}

/**
 * La fiche avec sa dérive (withDrift : commits sur ses voisins depuis l'apprentissage), à calculer avant de la servir pour que freshness
 * applique la décroissance de confiance. Le graphe rendu est gardé sans toucher à l'heure de sa dernière vérification ; jamais d'exception.
 */
async function drifted(cx: CacheCx, graph: Graph, f: Feature): Promise<Graph> {
  // Calculée il y a moins de REFRESH_MS (un agent après l'autre) : pas de nouvel appel git.
  const at = Date.parse(graph.features[f.id]?.derive?.calcule ?? '')
  if (Number.isFinite(at) && (await cx.now()) - at < REFRESH_MS) return graph
  const next = await withDrift(cx.io, graph, f).catch(cx.avale('cache.derive', graph))
  if (next === graph) return graph
  return keepGraph(cx, next, cx.cache.graphCache.get(graph.projet.cle)?.refreshedAt ?? 0)
}

/**
 * Le graphe du projet : relu et rafraîchi (hash git) au plus toutes les 30 s, sauf `force`.
 * S'il n'existe pas, la couche mécanique se construit tout de suite avec `build` (moins de 2 s, sans LLM).
 */
export async function graphOf(cx: Pick<CacheCx, 'io' | 'cache' | 'now' | 'avale'>, ref: ProjectRef, opt: { build?: boolean; force?: boolean } = {}): Promise<Graph | null> {
  const now = await cx.now()
  const held = cx.cache.graphCache.get(ref.cle)
  if (held && !opt.force && now - held.refreshedAt < REFRESH_MS) return held.graph
  const io = cx.io
  let graph = (await loadGraph(io, ref).catch(cx.avale('cache.graphe', null))) ?? held?.graph ?? null
  if (graph && isOutdated(graph)) {
    graph = await saveGraph(io, await buildMechanical(io, ref, graph))
  } else if (graph) {
    const r = await refreshGraph(io, graph)
    graph = r.graph
    // HEAD qui a bougé sans changement de contenu (un commit) : le commit indexé suit, sur le disque aussi.
    if (r.changed.length || r.removed.length || r.head) graph = await saveGraph(io, r.graph).catch(cx.avale('cache.sauvegarde', r.graph))
  } else if (opt.build) {
    graph = await saveGraph(io, await buildMechanical(io, ref))
  }
  return graph ? keepGraph(cx, graph, now) : null
}

/** Une fiche d'après son identifiant, son titre ou un alias. */
export function findFeature(graph: Graph, id: string): Feature | undefined {
  const s = slug(id)
  if (!s) return undefined
  const all = Object.values(graph.features)
  return graph.features[id] ?? graph.features[s] ?? all.find(f => slug(f.titre) === s || f.alias.some(a => slug(a) === s))
}

/** Le projet du flow courant, retrouvé après un rechargement du module. */
async function flowRefOf(cx: CacheCx, fc: FlowCache | null): Promise<ProjectRef | undefined> {
  if (!fc) return undefined
  const etat = cx.cache
  if (etat.flowRef?.cle === fc.cle) return etat.flowRef
  const ref = await resolveProject(cx.io).catch(cx.avale('cache.projet'))
  if (ref?.cle === fc.cle) etat.flowRef = ref
  return etat.flowRef?.cle === fc.cle ? etat.flowRef : undefined
}

/** Les stats des vues, recalculées après chaque changement du flow ou du graphe : le flow courant d'abord. */
export async function refreshStats(cx: CacheCx) {
  try {
    const etat = cx.cache
    const fc = await cx.lireFlowCache()
    const cle = fc?.cle ?? etat.shownRef?.cle
    const graph = cle ? (etat.graphCache.get(cle)?.graph ?? null) : null
    const nom = graph?.projet.nom ?? (etat.flowRef?.cle === cle ? etat.flowRef?.nom : etat.shownRef?.nom) ?? ''
    const stats = computeStats(graph, fc, nom)
    const build = etat.lastBuild
    await cx.majStats(() => (stats && build ? { ...stats, build } : stats))
  } catch (err) {
    cx.avale('cache.stats')(err)
    // les stats ne doivent jamais gêner le reste
  }
}

/** Ce que le cache vient de servir pendant le flow : fichiers (hits) et tokens injectés. */
export async function served(cx: CacheCx, cle: string, hits: readonly CacheHit[], injected: number, feature?: string) {
  const fc = await cx.lireFlowCache()
  if (!fc || fc.cle !== cle) return
  await cx.majFlowCache(f =>
    f ? { ...f, servis: [...f.servis, ...hits], injecte: f.injecte + injected, ...(f.feature || !feature ? {} : { feature }) } : f,
  )
  await refreshStats(cx)
}

/** Tokens comptés par ligne d'un Read partiel : 8 à 10 en pratique (§1.2 L9). */
const LINE_TOK = 9

/**
 * Un fichier lu pendant le flow : le chemin relatif, sa taille en tokens, qui l'a lu. Read : le fichier entier, ou limit × LINE_TOK ;
 * Bash (cat, sed -n, head, tail d'un seul fichier) : la taille de la sortie, via 'bash'. Un chemin hors du projet n'est pas compté.
 */
export function noteRead(cx: CacheCx, path: string, size: { limit?: unknown; tok?: number }, who: string, via?: 'bash') {
  cx.after(0, async () => {
    try {
      const fc = await cx.lireFlowCache()
      const ref = await flowRefOf(cx, fc)
      const p = ref ? relTo(ref.racine, path) : undefined
      if (!fc || !ref || !p || /^(~|\.\.)(\/|$)/.test(p)) return
      const { limit, tok: known } = size
      const tok =
        typeof known === 'number' ? known : typeof limit === 'number' && limit > 0 ? Math.round(limit * LINE_TOK) : await fileTokens(cx.io, ref.racine, p)
      const entry = { p, tok, par: who, ...(via ? { via } : {}) }
      await cx.majFlowCache(f => (f && f.cle === fc.cle ? { ...f, lus: [...f.lus, entry].slice(-500) } : f))
      await refreshStats(cx)
    } catch (err) {
      cx.avale('cache.mesure')(err)
      // la mesure ne doit jamais gêner l'outil
    }
  })
}

/** La sortie d'un Grep ou d'un Glob pendant le flow : ses tokens s'ajoutent à FlowCache.outils (lectures non attribuables à un fichier). */
export function noteToolOutput(cx: CacheCx, tok: number) {
  if (!(tok > 0)) return
  cx.after(0, async () => {
    try {
      await cx.majFlowCache(f => (f ? { ...f, outils: (f.outils ?? 0) + tok } : f))
      await refreshStats(cx)
    } catch (err) {
      cx.avale('cache.mesure')(err)
      // idem
    }
  })
}

export type CacheCall = Record<string, unknown> & { agentId?: string }

/** L'outil cache : la réponse en texte compact, les hits et les tokens injectés comptés pour le flow. */
export async function cacheTool(cx: CacheCx, e: CacheCall): Promise<string> {
  const action = text(e.action).toLowerCase()
  const projet = text(e.projet)
  const ref = await resolveProject(cx.io, projet || undefined)
  if (!ref) return `revo-flow cache : projet ${projet ? `« ${projet} » ` : 'courant '}introuvable (il faut un dossier suivi par git).`
  // Écrire ou comparer des hash demande le graphe à jour : un fichier créé ou modifié par un agent il y a moins de
  // REFRESH_MS serait sinon inconnu (chemin rejeté) ou déclaré frais à tort.
  const force = action === 'apprendre' || action === 'rafraichir' || action === 'diff'
  const graph = await graphOf(cx, ref, { build: true, force })
  if (!graph) return `revo-flow cache : le graphe de ${ref.nom} n’a pas pu être construit (git requis).`
  const flow = await cx.flow()
  const live = flow && flow.phase !== 'done' ? flow : null
  const builder = e.agentId ? cx.cache.builders.get(e.agentId) : undefined
  const who = (live ? cx.whoIs(live, e.agentId) : undefined) ?? (builder ? BUILDER : (e.agentId ?? 'lead'))
  let answer: string
  let hits: CacheHit[] = []
  let feature: string | undefined
  switch (action) {
    case 'chercher': {
      const q = text(e.requete) || text(e.feature)
      if (!q) return 'revo-flow cache : « requete » manquante (des mots-clés).'
      answer = searchText(graph, q)
      // Les fichiers listés comptent, à poids réduit, comme évités s'ils ne sont pas lus ensuite (L12).
      hits = searchHits(graph, q, who)
      break
    }
    case 'feature': {
      const id = text(e.feature) || text(e.requete)
      const found = findFeature(graph, id)
      if (!found) {
        answer = `Pas de fiche « ${id} » dans le cache de ${ref.nom}.\n${searchText(graph, id)}`
        break
      }
      const g = await drifted(cx, graph, found)
      const f = g.features[found.id] ?? found
      answer = featureText(g, f)
      hits = servedFiles(g, f, who)
      feature = f.id
      break
    }
    case 'voisins': {
      const raw = text(e.chemin)
      if (!raw) return 'revo-flow cache : « chemin » manquant (relatif à la racine du projet).'
      const depth = Math.min(2, Math.max(1, Math.round(Number(e.profondeur) || 1)))
      const p = relTo(ref.racine, raw) ?? raw
      answer = neighborsText(graph, p, depth)
      hits = neighborHits(graph, p, depth, who)
      break
    }
    case 'diff':
      answer = await diffTool(cx, e, ref, graph)
      break
    case 'rafraichir':
      answer = await refreshTool(cx, e, ref, graph)
      break
    case 'apprendre':
      return learnTool(cx, e, ref, graph, live, builder)
    case 'oublier': {
      const f = findFeature(graph, text(e.feature))
      if (!f) return `revo-flow cache : pas de fiche « ${text(e.feature)} » dans ${ref.nom}, rien à oublier.`
      const { [f.id]: _gone, ...rest } = graph.features
      keepGraph(cx, await saveGraph(cx.io, { ...graph, features: rest }), await cx.now())
      await refreshStats(cx)
      return `revo-flow cache : fiche « ${f.titre} » oubliée.`
    }
    case 'candidates':
      answer = candidatesText(graph)
      break
    default:
      return `revo-flow cache : action « ${action} » inconnue (chercher, feature, voisins, diff, rafraichir, apprendre, oublier, candidates).`
  }
  await served(cx, ref.cle, hits, tokensOf(answer), feature)
  return answer
}

/** Le nombre de fichiers comparés par un `diff` sur une fiche entière. */
const DIFF_FILES = 5

/** Les chemins passés à `rafraichir` : `fichiers` ([{p}] ou chaînes) et `chemin`, rendus relatifs à la racine. */
function pathsOf(e: CacheCall, root: string): string[] {
  const raw = [
    ...(Array.isArray(e.fichiers) ? e.fichiers : []).map(x => (typeof x === 'string' ? x : typeof x === 'object' && x !== null ? text((x as { p?: unknown }).p) : '')),
    text(e.chemin),
  ]
  return [...new Set(raw.map(p => text(p)).filter(Boolean).map(p => relTo(root, p) ?? p))]
}

/**
 * `diff` : ce qui a changé depuis l'apprentissage. Avec feature, ses fichiers périmés (5 au plus, dans l'ordre de la fiche) ;
 * avec chemin, ce fichier seul, comparé au hash appris par la fiche la plus récente qui le contient. Les diffs se calculent l'un après l'autre.
 */
async function diffTool(cx: CacheCx, e: CacheCall, ref: ProjectRef, graph: Graph): Promise<string> {
  const id = text(e.feature)
  const raw = text(e.chemin)
  let f: Feature | undefined
  let p: string | undefined
  let list: PerimeEntry[]
  if (id) {
    f = findFeature(graph, id)
    if (!f) return `revo-flow cache : pas de fiche « ${id} » dans ${ref.nom}, rien à comparer.`
    list = perimeOf(graph, f)
  } else if (raw) {
    const rel = relTo(ref.racine, raw) ?? raw
    p = resolveKey(graph, rel) ?? rel
    const key = p
    const owners = Object.values(graph.features)
      .filter(x => x.fichiers.some(ff => ff.p === key))
      .sort((a, b) => b.appris.le.localeCompare(a.appris.le))
    if (!owners.length) return `revo-flow cache : pas de fiche ne connaît ${key}, rien à comparer (relis le fichier).`
    const learnedHash = owners[0]!.fichiers.find(ff => ff.p === key)!.h
    const now = graph.fichiers[key]?.h ?? ''
    list = sameHash(learnedHash, now) ? [] : [{ p: key, depuis: learnedHash, nouveau: now }]
  } else {
    return 'revo-flow cache : « feature » ou « chemin » manquant pour diff.'
  }
  const shown = list.slice(0, DIFF_FILES)
  const diffs: DiffEntry[] = []
  for (const x of shown) diffs.push({ p: x.p, depuis: x.depuis, diff: await diffSince(cx.io, graph.projet.racine, x.p, x.depuis, x.nouveau) })
  const rest = list.slice(DIFF_FILES).map(x => x.p)
  const answer = diffText(graph, f, p, diffs)
  return rest.length ? `${answer}\nAussi modifiés (action diff avec chemin) : ${rest.join(', ')}` : answer
}

/**
 * `rafraichir` : les fichiers relus et toujours conformes à la fiche reprennent leur hash courant (refreshFiles) ;
 * résumé, flux, pièges et confiance ne bougent pas. Le graphe est enregistré.
 */
async function refreshTool(cx: CacheCx, e: CacheCall, ref: ProjectRef, graph: Graph): Promise<string> {
  const id = text(e.feature)
  if (!id) return 'revo-flow cache : « feature » manquante pour rafraichir.'
  const f = findFeature(graph, id)
  if (!f) return `revo-flow cache : pas de fiche « ${id} » dans ${ref.nom}, rien à rafraîchir.`
  const paths = pathsOf(e, ref.racine)
  if (!paths.length) return `revo-flow cache : « fichiers » manquants (les chemins relus et toujours conformes à la fiche « ${f.id} »).`
  const now = await cx.now()
  const r = refreshFiles(graph, f.id, paths, { le: new Date(now).toISOString(), commit: graph.projet.indexe.commit, branche: graph.projet.indexe.branche })
  const unknown = r.unknown.length ? [`Chemins inconnus de la fiche (ignorés) : ${r.unknown.join(', ')}.`] : []
  if (!r.refreshed.length) return [`revo-flow cache : aucun des fichiers donnés n'appartient à la fiche « ${f.id} », rien de rafraîchi.`, ...unknown].join('\n')
  const saved = keepGraph(cx, await saveGraph(cx.io, r.graph), now)
  await refreshStats(cx)
  const left = (saved.features[f.id] ?? r.graph.features[f.id])?.perime.map(x => x.p) ?? []
  return [
    `revo-flow cache : fiche « ${f.id} » rafraîchie : ${plural(r.refreshed.length, 'fichier')} ; ${left.length ? `encore périmés : ${left.join(', ')}.` : 'fiche redevenue fraîche.'}`,
    ...unknown,
  ].join('\n')
}

/** Les objets d'un tableau de l'appel ; [] pour tout le reste. */
const objets = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : [])

/** Ce que l'appel `apprendre` donne, chemins rendus relatifs ; un champ absent de l'appel reste absent (learn garde la valeur de la fiche). */
function learnInput(e: CacheCall, id: string, racine: string): LearnInput {
  const rel = (p: string) => relTo(racine, p) ?? p
  return {
    feature: id,
    ...(text(e.titre) ? { titre: text(e.titre) } : {}),
    ...(text(e.resume) ? { resume: text(e.resume) } : {}),
    // Un champ absent de l'appel reste undefined : learn garde alors la valeur de la fiche (un tableau vide l'effacerait).
    ...(Array.isArray(e.alias) ? { alias: texts(e.alias) } : {}),
    ...(Array.isArray(e.flux) ? { flux: texts(e.flux) } : {}),
    ...(Array.isArray(e.entrees) ? { entrees: texts(e.entrees) } : {}),
    ...(Array.isArray(e.fichiers)
      ? {
          fichiers: objets(e.fichiers)
            .map(f => ({ p: rel(text(f.p)), ...(text(f.role) ? { role: text(f.role) } : {}) }))
            .filter(f => f.p),
        }
      : {}),
    ...(Array.isArray(e.pieges)
      ? {
          pieges: objets(e.pieges)
            .map(x => ({ txt: text(x.txt), ...(text(x.p) ? { p: rel(text(x.p)) } : {}) }))
            .filter(x => x.txt),
        }
      : {}),
    ...(Array.isArray(e.deps) ? { deps: texts(e.deps) } : {}),
    corrections: texts(e.corrections),
  }
}

/** Le modèle qui apprend : celui de l'agent du flow ou du build, sinon celui de l'orchestrateur, sinon celui de la session. */
async function learnModel(cx: CacheCx, e: CacheCall, live: Flow | null, builder: Builder | undefined): Promise<string | undefined> {
  if (e.agentId) return live?.agents.find(a => a.agentId === e.agentId)?.modelId ?? builder?.model
  return (await cx.leadModel()) || (await cx.sessionModel().catch(() => ''))
}

/** `apprendre` : la fiche est écrite (chemins inconnus rejetés), avec qui l'a apprise, sur quel modèle, à quelle confiance. */
async function learnTool(cx: CacheCx, e: CacheCall, ref: ProjectRef, graph: Graph, live: Flow | null, builder: Builder | undefined) {
  const id = slug(text(e.feature) || text(e.titre))
  if (!id) return 'revo-flow cache : « feature » manquante (identifiant court, ex. double-session).'
  const now = await cx.now()
  const isLead = live !== null && !e.agentId
  const modele = await learnModel(cx, e, live, builder)
  const ctx: LearnContext = {
    source: builder ? 'build' : live ? `flow:${live.id}` : 'manuel',
    ...(modele ? { modele } : {}),
    commit: graph.projet.indexe.commit,
    branche: graph.projet.indexe.branche,
    le: new Date(now).toISOString(),
    ...(builder ? { confiance: 0.75 } : isLead ? { confiance: 0.9 } : {}),
  }
  const { graph: next, rejected, refus, avertissement } = learn(graph, learnInput(e, id, ref.racine), ctx)
  const rejectedLine = rejected.length ? [`Chemins rejetés, inconnus du projet : ${rejected.join(', ')}`] : []
  // Une nouvelle fiche sans aucun fichier connu n'est pas écrite : elle ne pourrait jamais devenir périmée.
  if (refus) return [`revo-flow cache : ${refus}`, ...rejectedLine].join('\n')
  const saved = keepGraph(cx, await saveGraph(cx.io, next), now)
  noteLearned(cx.cache, live, builder, id)
  await refreshStats(cx)
  const f = saved.features[id]
  return [
    `revo-flow cache : fiche « ${f?.titre ?? id} » apprise (${plural(f?.fichiers.length ?? 0, 'fichier')}).`,
    ...(avertissement ? [`⚠ ${avertissement}`] : []),
    ...rejectedLine,
  ].join('\n')
}

/** La fiche apprise compte pour le flow en cours et pour le sous-agent de construction qui l'a écrite. */
function noteLearned(etat: CacheEtat, live: Flow | null, builder: Builder | undefined, id: string) {
  const learned = etat.learned
  if (live) {
    if (learned.flowId !== live.id) Object.assign(learned, { flowId: live.id, features: [] })
    if (!learned.features.includes(id)) learned.features.push(id)
  }
  if (builder && !builder.learned.includes(id)) builder.learned.push(id)
}

/** Délai laissé à Haiku pour trancher la zone grise : au-delà, pas de fiche (le lancement ne doit pas attendre). */
const RERANK_MS = 5_000

/**
 * La fiche que vise la demande (matchZone) : zone nette, celle de BM25 ; zone grise, celle que Haiku choisit parmi les candidates
 * (rerankPrompt, parseRerank) ; échec, délai dépassé ou « aucune » : pas de fiche. Jamais d'exception.
 */
export async function pickFeature(cx: CacheCx, graph: Graph, request: string): Promise<{ id: string; byHaiku: boolean } | undefined> {
  try {
    const z = matchZone(graph, request)
    if (z.zone === 'nette' && z.id) return { id: z.id, byHaiku: false }
    if (z.zone !== 'grise' || !z.candidats.length) return undefined
    const r = await cx.complete({ model: 'haiku', effort: 'low', prompt: rerankPrompt(request, z.candidats), maxTokens: 60, timeoutMs: RERANK_MS })
    const id = r.isAnswered ? parseRerank(r.text, z.candidats) : undefined
    return id && graph.features[id] ? { id, byHaiku: true } : undefined
  } catch (err) {
    cx.avale('cache.rerank')(err)
    return undefined
  }
}

/** La fiche proposée, avec sa dérive, si l'utilisateur l'accepte (sans personne à qui demander : utilisée ; dialogue fermé : ignorée). */
async function confirmedFeature(cx: CacheCx, graph: Graph, request: string): Promise<{ graph: Graph; f: Feature | undefined }> {
  const picked = await pickFeature(cx, graph, request)
  let f = picked ? graph.features[picked.id] : undefined
  if (!f) return { graph, f: undefined }
  const g = await drifted(cx, graph, f)
  f = g.features[f.id] ?? f
  const by = picked?.byHaiku ? ' (proposée par Haiku)' : ''
  const q = `Je pense qu’il s’agit de « ${f.titre} »${by} (confiance ${frac(freshness(g, f).confiance)}) : utiliser la fiche du cache ?`
  const answer = await cx.askOr(q, ['Utiliser', 'Ignorer'], { headless: 'Utiliser', dismissed: 'Ignorer' })
  return { graph: g, f: answer === 'Utiliser' ? f : undefined }
}

/** Au lancement d'un flow : la mesure repart de zéro, puis le brief du cache (avec confirmation si une fiche correspond). */
export async function startFlowCache(cx: CacheCx, flowId: string, request: string): Promise<string | undefined> {
  const etat = cx.cache
  await cx.majFlowCache(() => null)
  Object.assign(etat.learned, { flowId, features: [] })
  etat.endNote = ''
  etat.flowRef = await resolveProject(cx.io).catch(cx.avale('cache.projet'))
  const ref = etat.flowRef
  if (!ref) {
    await refreshStats(cx)
    return undefined
  }
  // La mesure (tokens lus) tourne même sans cache : c'est la population « sans cache » du journal.
  await cx.majFlowCache(() => ({ cle: ref.cle, cache: cx.opts.cache, servis: [], lus: [], outils: 0, injecte: 0 }))
  if (!cx.opts.cache) return undefined
  const built = await graphOf(cx, ref, { build: true }).catch(cx.avale('cache.graphe', null))
  if (!built) return undefined
  const { graph, f } = await confirmedFeature(cx, built, request)
  // Sans fiche : la carte à froid (fichiers probables pour la demande, avec leur résumé) plutôt qu'une liste de features seule.
  const brief = briefText(graph, f, undefined, request)
  const hits = f ? servedFiles(graph, f, 'brief') : []
  await cx.majFlowCache(fc => (fc ? { ...fc, servis: hits, injecte: tokensOf(brief), ...(f ? { feature: f.id } : {}) } : fc))
  await refreshStats(cx)
  return brief
}

/** Les fiches apprises pendant ce flow, pour la notification de fin ; undefined s'il n'y en a pas. */
function learnedNote(etat: CacheEtat, flowId: string): string | undefined {
  const learned = etat.learned
  if (learned.flowId !== flowId || !learned.features.length) return undefined
  const n = learned.features.length
  return `fiche${n > 1 ? 's' : ''} « ${learned.features.join(' », « ')} » apprise${n > 1 ? 's' : ''}`
}

/**
 * Tous les agents ont fini et l'orchestrateur conclut : s'il n'a appelé « apprendre » pour aucune feature,
 * revo-flow écrit une fiche minimale (fichiers modifiés : coeur ; fichiers lus : peripherique). Ce n'est qu'un filet.
 */
export async function learnAtEnd(cx: CacheCx, flow: Flow) {
  const etat = cx.cache
  etat.endNote = ''
  if (!cx.opts.cache) return
  const note = learnedNote(etat, flow.id)
  if (note) {
    etat.endNote = note
    return
  }
  const fc = await cx.lireFlowCache()
  const ref = await flowRefOf(cx, fc)
  if (!fc || !ref) return
  const graph = await graphOf(cx, ref, { force: true })
  if (!graph) return
  const changed = [...new Set((await cx.entrees()).map(x => relTo(ref.racine, x.path)).filter((p): p is string => !!p))]
  const seen = [...new Set(fc.lus.map(l => l.p))].filter(p => !changed.includes(p))
  const files = [...changed.map(p => ({ p, role: 'coeur' })), ...seen.map(p => ({ p, role: 'peripherique' }))]
  if (files.length === 0) return
  const id = fc.feature ?? (slug(flow.title) || `flow-${flow.id}`)
  const now = await cx.now()
  const modele = await cx.leadModel()
  const ctx: LearnContext = {
    source: `flow:${flow.id}`,
    ...(modele ? { modele } : {}),
    commit: graph.projet.indexe.commit,
    branche: graph.projet.indexe.branche,
    le: new Date(now).toISOString(),
    confiance: 0.5,
  }
  const r = autoFiche(graph, id, files, ctx)
  if (r.graph === graph) return
  keepGraph(cx, await saveGraph(cx.io, r.graph), now)
  // La fiche écrite compte comme apprise par ce flow (journal : comparaison avant / après par feature).
  Object.assign(etat.learned, { flowId: flow.id, features: [r.id] })
  etat.endNote = r.rattachee ? `fiche auto « ${r.id} » (rattachée)` : `brouillon « ${r.id} »`
}

/**
 * Le flow est fini : son entrée dans le journal du graphe (cache actif ou non : c'est la mesure), usages et gains des fiches servies,
 * fiche servie complétée des fichiers lus. Cache désactivé : seulement si le graphe existe déjà (on ne le construit pas pour mesurer).
 */
export async function closeFlowCache(cx: CacheCx, verifP: Promise<VerifJournal | undefined> = Promise.resolve(undefined)) {
  const etat = cx.cache
  const fc = await cx.lireFlowCache()
  if (!fc) return
  // Un flow arrêté n'est pas représentatif : ni journal, ni fiche complétée.
  const flow = await cx.flow()
  if (flow?.isStopped === true) return
  const ref = await flowRefOf(cx, fc)
  if (!ref) return
  // Ce qui appartient à ce flow est lu tout de suite : la vérification peut finir après le lancement du flow suivant.
  const appris = flow && etat.learned.flowId === flow.id ? [...etat.learned.features] : []
  const verif = await verifP.catch(() => undefined)
  const isCache = cx.opts.cache
  const graph = isCache ? await graphOf(cx, ref) : (etat.graphCache.get(ref.cle)?.graph ?? (await loadGraph(cx.io, ref).catch(cx.avale('cache.graphe', null))))
  if (!graph) return
  const now = await cx.now()
  let next = recordCacheUsage(graph, fc, { le: new Date(now).toISOString(), appris }, verif ? { verif } : undefined)
  if (isCache && fc.feature && next.features[fc.feature]) next = completeFiche(next, fc.feature, [...new Set(fc.lus.map(l => l.p))])
  // Sans cache, le graphe n'a pas été revérifié par hash : il ne passe pas pour frais.
  keepGraph(cx, await saveGraph(cx.io, next), isCache ? now : (etat.graphCache.get(ref.cle)?.refreshedAt ?? 0))
  await refreshStats(cx)
}

/**
 * L'extrait de la fiche servie qui concerne un sous-agent du flow (agentExtract) et les hits à enregistrer à son nom (par = sa clé).
 * Rien sans cache, sans fiche servie ou sans graphe ; jamais d'exception : l'extrait est un bonus, il ne doit pas gêner le lancement.
 */
export async function agentCacheExtract(cx: CacheCx, a: FlowAgent, prompt: unknown): Promise<{ cle: string; text: string; hits: CacheHit[] } | undefined> {
  if (!cx.opts.cache) return undefined
  try {
    const fc = await cx.lireFlowCache()
    if (!fc?.feature) return undefined
    const ref = await flowRefOf(cx, fc)
    const fresh = ref ? await graphOf(cx, ref) : null
    const servedF = fresh?.features[fc.feature]
    if (!fresh || !servedF) return undefined
    const graph = await drifted(cx, fresh, servedF)
    const f = graph.features[servedF.id] ?? servedF
    const agent: AgentInfo = { name: a.name, tasks: a.tasks.map(t => t.title), prompt: typeof prompt === 'string' ? prompt : '' }
    const extrait = agentExtract(graph, f, agent)
    if (!extrait) return undefined
    return { cle: fc.cle, text: extrait, hits: servedSubset(graph, f, extractFiles(graph, f, agent), a.key) }
  } catch (err) {
    cx.avale('cache.extrait')(err)
    return undefined
  }
}

/** Le paragraphe du cache d'un sous-agent : les consignes de recherche seulement si le projet a des fiches. */
export async function agentCacheMode(cx: CacheCx): Promise<AgentCache> {
  if (!cx.opts.cache) return false
  const fc = await cx.lireFlowCache()
  const graph = fc ? cx.cache.graphCache.get(fc.cle)?.graph : undefined
  if (!graph) return 'fiches'
  return Object.keys(graph.features).length ? 'fiches' : 'graphe'
}

/** Au plus autant de features nommées dans le rappel après compaction (comme la ligne « features connues » du brief). */
const RECAP_MAX = 15

/** Rappel après compaction : la fiche servie et les features connues du projet. */
export function cacheRecap(cx: { cache: CacheEtat; opts: { cache: boolean } }, fc: FlowCache | null): string | undefined {
  const graph = fc && cx.opts.cache ? cx.cache.graphCache.get(fc.cle)?.graph : undefined
  if (!fc || !graph) return undefined
  // Les brouillons (fiches auto non rattachées) restent hors du rappel, comme hors du brief.
  const ids = Object.values(graph.features)
    .filter(f => !isDraft(f))
    .map(f => f.id)
  const known = ids.length > RECAP_MAX ? `${ids.slice(0, RECAP_MAX).join(', ')}… (+${ids.length - RECAP_MAX})` : ids.join(', ')
  return `Cache revo-flow (${graph.projet.nom}) : ${fc.feature ? `fiche servie « ${fc.feature} » ; ` : ''}features connues : ${known || 'aucune'}. Outil ${CACHE_TOOL}.`
}

/** Modifie projet.verif du graphe et l'enregistre ; jamais d'exception (la vérification ne doit pas gêner le flow). */
export async function saveVerif(cx: Pick<CacheCx, 'io' | 'cache' | 'now' | 'avale'>, ref: ProjectRef, change: (v: ProjetVerif | undefined) => ProjetVerif) {
  try {
    const held = cx.cache.graphCache.get(ref.cle)
    const graph = held?.graph ?? (await graphOf(cx, ref))
    if (!graph) return
    const next = { ...graph, projet: { ...graph.projet, verif: change(graph.projet.verif) } }
    keepGraph(cx, await saveGraph(cx.io, next), held?.refreshedAt ?? (await cx.now()))
  } catch (err) {
    cx.avale('cache.verif')(err)
    // le graphe sera réécrit au prochain changement
  }
}
