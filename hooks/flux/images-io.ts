// Les images jointes (v3.18) côté moteur. Pas de `$` ici : register.tsx passe un ImagesCx. Deux voies, car aucune ne couvre tout :
// - la demande /revo-flow : une commande ne déclenche ni prompt.submit ni pièces jointes de UserPromptSubmit ; Claude Code écrit en
//   revanche le chemin de chaque image dans la transcription, sous l'identifiant de prompt de la commande ;
// - un message envoyé pendant le flow : prompt.submit donne ses octets (classic.UserPromptSubmit, qui donne un chemin, peut être
//   sauté par un plugin géré, comme classic.Stop en v3.10).
// Les images sont copiées dans le dossier tool-results de la session, où Claude Code range déjà les siennes : lisible par les agents sans
// demande, gardé après un redémarrage (reprise du flow), supprimé avec la session ; l'original, lui, peut disparaître.
import type { Flow } from '../../types'
import { ajouteImages, extensionImage, imagesBrief, imagesDuTranscrit, imagesMessage } from '../images'
import type { Avale } from '../erreurs'

/** Une tranche des octets d'une pièce jointe ($.prompt.media) : `next` = où reprendre ; sans base64, illisible. */
export type Tranche = { base64?: string | undefined; next?: number | undefined }
/** Une pièce jointe d'un message, telle que prompt.submit la liste. */
export type PieceJointe = { type: string; mediaType?: string; id?: string }

export type ImagesCx = {
  /** La session : sa transcription et l'identifiant du prompt en cours ($.session.info). */
  session(): Promise<{ transcriptPath: string; promptId?: string }>
  taille(chemin: string): Promise<number>
  lis(chemin: string, offset: number, length: number): Promise<string>
  existe(chemin: string): Promise<boolean>
  copie(de: string, vers: string): Promise<void>
  ecris(chemin: string, base64: string): Promise<void>
  media(id: string, offset: number): Promise<Tranche>
  flow(): Promise<Flow | null>
  setFlow(change: (f: Flow) => Flow): Promise<unknown>
  avale: Avale
}

const MIO = 1024 * 1024
/** Un bloc de la transcription : le plus que $.fs.read rend en une fois. */
export const BLOC = 4 * MIO
/** Deux blocs se recouvrent d'autant : une ligne de chemin, courte, est toujours entière dans l'un des deux. */
const RECOUVREMENT = 64 * 1024
/** Au plus tant d'octets lus après la commande ; les images elles-mêmes y sont en base64. */
const LECTURE_MAX = 64 * MIO
/** Au plus tant d'octets gardés pour une image. */
const IMAGE_MAX = 32 * MIO

/** Où chercher les images de la demande : la transcription à partir de sa taille actuelle, et le prompt de la commande ; {} sans transcription. */
export async function repereDemande(cx: ImagesCx): Promise<Pick<Flow, 'demande'>> {
  try {
    const { transcriptPath: chemin, promptId: prompt } = await cx.session()
    if (!chemin || !prompt) return {}
    // Première demande d'une session neuve : la transcription n'existe pas encore, on la lira du début.
    return { demande: { chemin, prompt, octet: await cx.taille(chemin).catch(() => 0) } }
  } catch (err) {
    cx.avale('images.repere')(err)
    return {}
  }
}

/** Les chemins des images de la demande, lus bloc par bloc dans la transcription. */
async function cheminsDemande(cx: ImagesCx, d: NonNullable<Flow['demande']>): Promise<string[]> {
  const fin = Math.min(await cx.taille(d.chemin), d.octet + LECTURE_MAX)
  const trouves: string[] = []
  for (let o = d.octet; o < fin; o += BLOC - RECOUVREMENT) {
    trouves.push(...imagesDuTranscrit(await cx.lis(d.chemin, o, Math.min(BLOC, fin - o)), d.prompt))
  }
  return [...new Set(trouves)]
}

/** Le chemin d'une image du flow dans le dossier de la session ; undefined si la session n'a pas de transcription. */
async function destination(cx: ImagesCx, nom: string): Promise<string | undefined> {
  const { transcriptPath } = await cx.session()
  return transcriptPath ? `${transcriptPath.replace(/\.jsonl$/, '')}/tool-results/revo-flow-${nom}` : undefined
}

/** L'image copiée dans le dossier de la session, ou son chemin d'origine si la copie échoue. */
async function copieImage(cx: ImagesCx, flowId: string, chemin: string, i: number): Promise<string> {
  try {
    const vers = await destination(cx, `${flowId}-demande-${i + 1}.${extensionImage(undefined, chemin)}`)
    if (!vers) return chemin
    await cx.copie(chemin, vers)
    return vers
  } catch (err) {
    cx.avale('images.copie')(err)
    return chemin
  }
}

/**
 * À la pose du plan : les images de la demande /revo-flow rejoignent le flow (une seule fois, le repère est alors effacé). Rend le
 * nombre d'images du flow. Ne lève jamais : sans images, le flow continue comme avant.
 */
export async function imagesDeLaDemande(cx: ImagesCx): Promise<number> {
  try {
    const flow = await cx.flow()
    if (!flow?.demande) return flow?.images?.length ?? 0
    const chemins = await cheminsDemande(cx, flow.demande)
    const copies = await Promise.all(chemins.map((c, i) => copieImage(cx, flow.id, c, i)))
    // Celles de la demande d'abord : un message envoyé pendant la planification a pu en ajouter d'autres.
    const images = ajouteImages(copies, flow.images ?? [])
    await cx.setFlow(({ demande: _d, ...f }) => (images.length ? { ...f, images } : f))
    return images.length
  } catch (err) {
    cx.avale('images.demande')(err)
    return 0
  }
}

/** Les octets d'une image en base64, tranche par tranche ; undefined si elle est illisible ou trop lourde. */
async function octetsDe(cx: ImagesCx, id: string): Promise<string | undefined> {
  const tranches: string[] = []
  let o: number | undefined = 0
  while (o !== undefined) {
    const t: Tranche = await cx.media(id, o)
    if (t.base64 === undefined || o > IMAGE_MAX) return undefined
    tranches.push(atob(t.base64))
    o = t.next
  }
  // Recollées en octets : deux base64 bout à bout ne font pas un base64.
  return btoa(tranches.join(''))
}

/** Une image d'un message écrite dans le dossier de la session ; undefined si elle n'a pas pu l'être. */
async function ecrisImage(cx: ImagesCx, flowId: string, p: PieceJointe): Promise<string | undefined> {
  try {
    const vers = await destination(cx, `${flowId}-${p.id!.replace(/\W/g, '').slice(-12)}.${extensionImage(p.mediaType)}`)
    const base64 = vers && (await octetsDe(cx, p.id!))
    if (!base64) return undefined
    await cx.ecris(vers, base64)
    return vers
  } catch (err) {
    cx.avale('images.ecriture')(err)
    return undefined
  }
}

/**
 * Un message envoyé pendant un flow en cours : ses images sont gardées pour les agents qui restent à lancer. Rend le contexte à
 * ajouter au message ([] hors flow ou sans image). Les octets ne sont lisibles que pendant l'envoi : à attendre avant next.
 */
export async function imagesDuMessage(cx: ImagesCx, pieces: readonly PieceJointe[] | undefined): Promise<string[]> {
  const images = (pieces ?? []).filter(p => p.type === 'image' && p.id)
  const flow = images.length ? await cx.flow() : null
  if (!flow || flow.phase === 'done') return []
  const ecrites = (await Promise.all(images.map(p => ecrisImage(cx, flow.id, p)))).filter((c): c is string => !!c)
  if (!ecrites.length) return []
  await cx.setFlow(f => (f.id === flow.id ? { ...f, images: ajouteImages(f.images, ecrites) } : f))
  return [imagesMessage(ecrites)]
}

/** Le bloc des images pour le prompt d'un agent, précédé d'une ligne vide ; '' sans image encore sur le disque. */
export async function agentImages(cx: ImagesCx): Promise<string> {
  const images = (await cx.flow().catch(() => null))?.images ?? []
  const la = await Promise.all(images.map(c => cx.existe(c).catch(() => false)))
  const bloc = imagesBrief(images.filter((_, i) => la[i]))
  return bloc && `\n\n${bloc}`
}
