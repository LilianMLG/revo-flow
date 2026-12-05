// Les garde-fous du flow (P4, v3.10, docs/rd-v4/README.md §2.3) branchés au hook tool.call : le verdict de hooks/garde-fous.ts devient un
// toast (option « garde » à avertir, l'appel passe) ou un refus (refuser), et chaque déclenchement est compté dans le flow, pour le
// journal (gardeJournal) et le rapport. Pas de `$` ici : register.tsx passe un GardeCx (gardeCx).
import type { Flow, GardeDeclenchement, GardeJournal } from '../../types'
import { gardeVerdict, type GardeContexte, type GardeFamille, type GardeVerdict } from '../garde-fous'

/** avertir : un toast, l'appel passe ; refuser : l'appel est refusé avec le motif ; off : aucune garde. */
export type GardeMode = 'avertir' | 'refuser' | 'off'

/** L'option « garde » du plugin : avertir par défaut, et pour toute valeur inconnue. */
export const gardeOption = (v: unknown): GardeMode => (v === 'refuser' || v === 'off' ? v : 'avertir')

/** Les outils que la garde regarde : lire un secret, lancer une commande, écrire un fichier. */
export const GARDE_OUTILS = ['Read', 'Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit'] as const

/** Au plus autant de déclenchements gardés dans le flow. */
const GARDE_MAX = 100

/** Ce que la garde demande au moteur et à l'état de register.tsx ; les méthodes ne lèvent que comme $. */
export type GardeCx = {
  mode: GardeMode
  /** Le flow en cours (undefined hors flow). */
  flow(): Promise<Flow | undefined>
  /** La racine du dépôt du flow, si elle est connue. */
  racine(): Promise<string | undefined>
  /** Le dossier personnel de l'utilisateur, s'il est connu. */
  home(): Promise<string | undefined>
  /** Le dossier temporaire de la session ($.session.info), s'il est donné. */
  scratchpadDir(): Promise<string | undefined>
  /** Les noms des entrées d'un dossier ; rejette si le dossier n'existe pas. */
  noms(dossier: string): Promise<string[]>
  toast(text: string): void
  /** Garde le déclenchement dans le flow. */
  noter(d: GardeDeclenchement): Promise<unknown>
  /**
   * Le worktree voisin du même dépôt où le flow écrit, cette écriture comprise (v3.15, flux/worktree-io.ts) ; undefined s'il n'y en a
   * pas, ou si les écritures du flow tombent dans plusieurs worktrees. Absent : pas d'exception pour les worktrees.
   */
  worktree?(chemin: string): Promise<string | undefined>
}

/** L'appel d'outil tel que tool.call le donne : son nom, son agent (absent : l'orchestrateur), et ses champs d'entrée. */
export type GardeEvent = { tool: string; agentId?: string } & Record<string, unknown>

/** Les dossiers temporaires de Claude Code (sous /tmp et /private/tmp), quand la session n'en donne pas. */
const TEMPORAIRES = ['/private/tmp', '/tmp']

/** Les scratchpads : celui de la session, sinon les dossiers claude-* de /private/tmp et /tmp ; [] si rien n'est lisible. */
export async function gardeScratchpads(cx: Pick<GardeCx, 'scratchpadDir' | 'noms'>): Promise<string[]> {
  const dir = await cx.scratchpadDir().catch(() => undefined)
  if (dir) return [dir]
  const parts = await Promise.all(TEMPORAIRES.map(p => cx.noms(p).then(ns => ns.filter(n => n.startsWith('claude-')).map(n => `${p}/${n}`)).catch(() => [])))
  return parts.flat()
}

/** Le contexte de la politique : racine, dossier personnel et scratchpads. */
async function contexte(cx: GardeCx): Promise<GardeContexte> {
  const [racine, home, scratchpad] = await Promise.all([cx.racine(), cx.home(), gardeScratchpads(cx)])
  return { racine: racine ?? '', ...(home ? { home } : {}), scratchpad }
}

/** Qui a fait l'appel : l'orchestrateur, l'agent du plan, sinon un sous-agent hors plan (éclaireur, vérificateur). */
export function gardeAgent(flow: Flow, agentId: string | undefined): string {
  if (!agentId) return 'orchestrateur'
  return flow.agents.find(a => a.agentId === agentId)?.name ?? 'sous-agent'
}

/** Ajoute un déclenchement au flow (les GARDE_MAX derniers). */
export const ajouteGarde = (f: Flow, d: GardeDeclenchement): Flow => ({ ...f, garde: [...(f.garde ?? []), d].slice(-GARDE_MAX) })

/** Le déclenchement est noté ; en avertir : un toast et l'appel passe (undefined), en refuser : le texte du refus. */
async function applique(cx: GardeCx, v: NonNullable<GardeVerdict>, agent: string): Promise<string | undefined> {
  const refuse = cx.mode === 'refuser'
  await cx.noter({ famille: v.famille, motif: v.motif, agent, refuse })
  if (refuse) return `revo-flow garde-fous : ${v.motif}. Appel refusé (option « garde » de revo-flow) ; si c'est voulu, l'utilisateur peut la passer à « avertir ».`
  cx.toast(`revo-flow garde-fous : ${v.motif}`)
  return undefined
}

/**
 * Le refus de la garde pour un appel d'outil, ou undefined s'il passe. Seulement pendant un flow (orchestrateur et sous-agents) et
 * avec l'option garde active. En avertir, le toast est montré et l'appel passe. N'attrape rien : le .catch du hook laisse passer.
 */
export async function gardeDenial(cx: GardeCx, e: GardeEvent): Promise<string | undefined> {
  const flow = cx.mode === 'off' ? undefined : await cx.flow()
  if (!flow || flow.phase === 'done') return undefined
  const verdict = await verdictDe(cx, e)
  return verdict ? applique(cx, verdict, gardeAgent(flow, e.agentId)) : undefined
}

/** Le chemin écrit par Edit, Write ou NotebookEdit. */
const cheminEcrit = (e: GardeEvent) => String(e.file_path ?? e.notebook_path ?? '')

/**
 * Le verdict de la politique, sauf une écriture « hors dépôt » qui tombe dans le worktree voisin où le flow écrit (v3.15) : elle est du
 * flow, la porte et le rapport la suivent.
 */
async function verdictDe(cx: GardeCx, e: GardeEvent): Promise<GardeVerdict> {
  const v = gardeVerdict({ tool: e.tool, input: e }, await contexte(cx))
  return v?.famille === 'hors-depot' && (await cx.worktree?.(cheminEcrit(e))) ? undefined : v
}

const CLE: Record<GardeFamille, keyof GardeJournal['refus']> = { secrets: 'secrets', destructif: 'destructif', 'hors-depot': 'horsDepot' }

/** Le journal de la garde (R&D §4) : les appels signalés (passés) et les refus par famille. */
export function gardeJournal(garde: readonly GardeDeclenchement[] = []): GardeJournal {
  const refus = { secrets: 0, destructif: 0, horsDepot: 0 }
  for (const d of garde) if (d.refuse) refus[CLE[d.famille]]++
  return { avertis: garde.filter(d => !d.refuse).length, refus }
}
