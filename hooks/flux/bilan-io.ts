// /revo-flow bilan (v3.13) côté moteur : lire les rapports de flow sur le disque (~/.claude/revo-flow/rapports) et rendre le bilan
// du projet courant. Pas de `$` ici : register.tsx passe un BilanCx (fluxCx).
import { bilanText } from '../bilan'
import type { Avale } from '../erreurs'
import { normalizePath, resolveProject, type Io } from '../cache/store'

/** Ce que le bilan demande au moteur ; les méthodes ne lèvent que comme $. */
export type BilanCx = {
  io: Io
  /** Garde la trace d'une erreur avalée par un `.catch` (doctor la montre) ; rend undefined, ou le repli. */
  avale: Avale
}

/** Le nombre de flows relus par défaut. */
export const BILAN_DEFAUT = 30

/** Le dossier des rapports : ~/.claude/revo-flow/rapports ; undefined sans dossier personnel. */
export const dossierRapports = (home: string | undefined) => (home ? `${normalizePath(home)}/.claude/revo-flow/rapports` : undefined)

/** Les rapports du dossier (fichiers .md), lus ; un fichier illisible est écarté, un dossier absent donne []. */
async function lireRapports(cx: BilanCx, dossier: string): Promise<string[]> {
  const entrees = (await cx.io.fs.list(dossier).catch(cx.avale('bilan.dossier', []))) ?? []
  const noms = entrees.filter(e => e.kind === 'file' && e.name.endsWith('.md')).map(e => e.name)
  const textes = await Promise.all(noms.map(n => cx.io.fs.read(`${dossier}/${n}`).catch(() => '')))
  return textes.filter(t => typeof t === 'string' && t !== '')
}

/** Le nombre de flows demandé : « bilan 12 » ; 30 sans nombre ou avec un nombre illisible. */
export const nombreDemande = (n: string | undefined) => Math.max(1, Math.floor(Number(n)) || BILAN_DEFAUT)

/** /revo-flow bilan [n] : les n derniers rapports du projet courant, un verdict par flow, les échecs qui reviennent, le score par version. */
export async function bilanCommand(cx: BilanCx, n?: string): Promise<string> {
  const ref = await resolveProject(cx.io).catch(cx.avale('bilan.projet'))
  if (!ref) return 'revo-flow bilan : pas de projet git ici.'
  const dossier = dossierRapports(await cx.io.home())
  if (!dossier) return 'revo-flow bilan : dossier personnel introuvable, pas de rapports à relire.'
  return bilanText(await lireRapports(cx, dossier), ref.nom, nombreDemande(n))
}
