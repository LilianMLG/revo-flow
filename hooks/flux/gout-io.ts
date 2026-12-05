// Le goût de l'utilisateur (v3.13) côté moteur : l'outil gout, le brief au lancement d'un flow et la commande /revo-flow gout.
// Pas de `$` ici : register.tsx passe un GoutCx (fluxCx). Stockage à côté des papercuts : gout:<projet> et gout:global.
import type { Flow } from '../../types'
import { addGout, goutBrief, goutListText, parseGout, readGouts, type Gout } from '../gout'
import type { Avale } from '../erreurs'
import type { CacheEtat } from '../cache/flux'
import { resolveProject, type Io, type ProjectRef, type StoreSimple } from '../cache/store'

/** Ce que le goût demande au moteur et à l'état de register.tsx ; les méthodes ne lèvent que comme $. */
export type GoutCx = {
  cache: CacheEtat
  io: Io
  store: Pick<StoreSimple, 'get' | 'set' | 'delete'>
  now(): Promise<number>
  flow(): Promise<Flow | null>
  askOr(question: string, options: string[], fallback: { headless: string; dismissed: string }): Promise<string>
  /** Garde la trace d'une erreur avalée par un `.catch` (doctor la montre) ; rend undefined, ou le repli. */
  avale: Avale
}

/** La clé du store du goût global, partagé par tous les projets. */
export const GOUT_GLOBAL_KEY = 'gout:global'
/** La clé du store du goût d'un projet : celle de son cache (resolveProject). */
export const goutKeyOf = (cle: string) => `gout:${cle}`

/** Le projet du goût : celui du flow (son cache), sinon le dépôt de la session. */
async function goutRef(cx: GoutCx): Promise<ProjectRef | undefined> {
  return cx.cache.flowRef ?? (await resolveProject(cx.io).catch(cx.avale('gout.projet')))
}

/** Les goûts gardés sous une clé ; [] si le store est illisible. */
async function goutsDe(cx: GoutCx, key: string): Promise<Gout[]> {
  return readGouts(await cx.store.get(key).catch(cx.avale('gout.lecture')))
}

/** Les goûts du global et du projet (vide sans projet). */
async function lesGouts(cx: GoutCx, ref: ProjectRef | undefined): Promise<{ globaux: Gout[]; projet: Gout[] }> {
  const projet = ref ? await goutsDe(cx, goutKeyOf(ref.cle)) : []
  return { globaux: await goutsDe(cx, GOUT_GLOBAL_KEY), projet }
}

/** La clé où ranger un goût : le global, ou le projet ; undefined pour un goût de projet sans projet. */
const cleDe = (g: Gout, ref: ProjectRef | undefined) => (g.portee === 'global' ? GOUT_GLOBAL_KEY : ref && goutKeyOf(ref.cle))

/** Le goût validé, fusionné dans sa liste (global ou projet). */
async function noter(cx: GoutCx, e: Record<string, unknown>): Promise<string> {
  const flow = await cx.flow()
  const parsed = parseGout(e, { flow: flow?.title ?? '', le: new Date(await cx.now()).toISOString() })
  if ('error' in parsed) return parsed.error
  const key = cleDe(parsed.gout, await goutRef(cx))
  if (!key) return 'revo-flow gout : pas de projet git ici ; pour un goût valable partout, passe portee « global ».'
  const r = addGout(await goutsDe(cx, key), parsed.gout)
  await cx.store.set(key, r.list)
  return `revo-flow gout : noté (${parsed.gout.id}, ${parsed.gout.portee}, vu ×${r.vu}) ; tiens-en compte pour la suite.`
}

/**
 * L'outil gout : action noter, réservée à l'orchestrateur ; le goût validé (parseGout) est fusionné dans la liste du projet ou dans la
 * liste globale. Rend toujours un texte, jamais d'exception.
 */
export async function goutTool(cx: GoutCx, e: Record<string, unknown> & { agentId?: string }): Promise<string> {
  if (e.agentId) return 'revo-flow gout : réservé à l’orchestrateur ; dis-lui ce que l’utilisateur a refusé.'
  if (e.action !== 'noter') return 'revo-flow gout : action inconnue ; seule « noter » existe.'
  try {
    return await noter(cx, e)
  } catch (err) {
    cx.avale('gout.outil')(err)
    return 'revo-flow gout : non noté pour l’instant ; continue.'
  }
}

/** Au lancement d'un flow : le goût global puis celui du projet, pour le contexte de l'orchestrateur ; [] sans goût. */
export async function startGout(cx: GoutCx): Promise<string[]> {
  const { globaux, projet } = await lesGouts(cx, await goutRef(cx))
  const brief = goutBrief(globaux, projet)
  return brief ? [brief] : []
}

/** Les choix de l'effacement : le projet seul, et tout (global compris) s'il y a du global. */
function choixEffacement(globaux: number): string[] {
  return globaux ? ['Effacer ceux du projet', 'Tout effacer (global compris)', 'Annuler'] : ['Effacer ceux du projet', 'Annuler']
}

/** Les clés effacées selon la réponse ; [] pour Annuler, un dialogue fermé ou personne à qui demander. */
function clesEffacees(answer: string, ref: ProjectRef): string[] {
  if (answer === 'Tout effacer (global compris)') return [goutKeyOf(ref.cle), GOUT_GLOBAL_KEY]
  return answer === 'Effacer ceux du projet' ? [goutKeyOf(ref.cle)] : []
}

const goutsTexte = (n: number) => `${n} goût${n > 1 ? 's' : ''}`

/** L'effacement après confirmation : la question, puis les clés choisies effacées. */
async function effacer(cx: GoutCx, ref: ProjectRef, globaux: number, projet: number): Promise<string> {
  const question = `Effacer le goût noté sur ${ref.nom} (${goutsTexte(projet)} du projet, ${goutsTexte(globaux)} en global) ?`
  const cles = clesEffacees(await cx.askOr(question, choixEffacement(globaux), { headless: 'Annuler', dismissed: 'Annuler' }), ref)
  if (!cles.length) return `revo-flow gout · ${ref.nom} : rien n’a été effacé.`
  for (const k of cles) await cx.store.delete(k)
  return `revo-flow gout · ${ref.nom} : ${cles.length > 1 ? 'goût du projet et goût global effacés' : 'goût du projet effacé'}.`
}

/**
 * /revo-flow gout : le goût global et celui du projet courant. clear : effacé après confirmation (le projet, ou tout ; sans personne à qui
 * demander ou dialogue fermé : rien n'est effacé).
 */
export async function goutCommand(cx: GoutCx, isClear: boolean): Promise<string> {
  const ref = await resolveProject(cx.io).catch(cx.avale('gout.projet'))
  if (!ref) return 'revo-flow gout : pas de projet git ici.'
  const { globaux, projet } = await lesGouts(cx, ref)
  if (!isClear || globaux.length + projet.length === 0) return goutListText(globaux, projet, ref.nom)
  return effacer(cx, ref, globaux.length, projet.length)
}
