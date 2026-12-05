// Le worktree voisin d'un flow (v3.15) côté moteur : les worktrees du dépôt (git worktree list, sinon les fichiers .git des dossiers
// écrits), et le worktree adopté par la porte. Pas de `$` ici : register.tsx et la porte passent un WorktreeCx (le PorteCx en est un).
import type { Entry } from '../../types'
import { normalizePath } from '../cache/store'
import { contient, dossiersCandidats, ecritDehors, gitdirSous, parseWorktrees, worktreeDuFlow } from '../worktree'

/** Ce que la lecture des worktrees demande : git dans un dossier (sans lever, '' en cas d'échec), lire un fichier, les écritures du flow. */
export type WorktreeCx = {
  git(racine: string, args: string[]): Promise<string>
  fs: { read(path: string): Promise<string> }
  entrees(): Promise<Entry[]>
}

/** Les worktrees liés trouvés par leur fichier .git (gitdir sous le .git/worktrees/ de la racine), quand git worktree list ne répond pas. */
async function worktreesParGitdir(cx: WorktreeCx, racine: string, ecritures: string[]): Promise<string[]> {
  const dossiers = dossiersCandidats(ecritures)
  const lus = await Promise.all(dossiers.map(d => cx.fs.read(`${d}/.git`).then(t => (typeof t === 'string' ? t : ''), () => '')))
  return [normalizePath(racine), ...dossiers.filter((_, i) => gitdirSous(lus[i]!, racine))]
}

/** Les worktrees du dépôt de la racine, le principal d'abord. */
async function worktreesDe(cx: WorktreeCx, racine: string, ecritures: string[]): Promise<string[]> {
  const liste = parseWorktrees(await cx.git(racine, ['worktree', 'list', '--porcelain']))
  return liste.length ? liste : worktreesParGitdir(cx, racine, ecritures)
}

/**
 * Le worktree du flow (worktreeDuFlow) d'après les fichiers marqués par les outils, plus `extra` (l'écriture que la garde examine) ;
 * undefined sans écriture hors de la racine (git n'est alors pas lancé). Ne lève jamais.
 */
export async function worktreeDesEcritures(cx: WorktreeCx, racine: string | undefined, extra: string[] = []): Promise<string | undefined> {
  try {
    const ecritures = [...(await cx.entrees()).map(e => e.path), ...extra]
    if (!racine || !ecritDehors(racine, ecritures)) return undefined
    return worktreeDuFlow(racine, ecritures, await worktreesDe(cx, racine, ecritures))
  } catch {
    return undefined
  }
}

/** La porte adopte le worktree du flow (ou l'oublie) : g.worktree, relu à chaque porte, au brief du vérificateur et à la fin du flow. */
export async function adopteWorktree(cx: WorktreeCx, g: { ref: { racine: string }; worktree?: string | undefined }): Promise<string | undefined> {
  g.worktree = await worktreeDesEcritures(cx, g.ref.racine)
  return g.worktree
}

/**
 * Pour la garde (v3.15) : le worktree du flow si cette écriture y tombe, avec toutes les autres écritures du flow hors de la racine ;
 * undefined sinon (l'écriture reste « hors dépôt »).
 */
export async function worktreePour(cx: WorktreeCx, racine: Promise<string | undefined>, chemin: string): Promise<string | undefined> {
  const w = await worktreeDesEcritures(cx, await racine.catch(() => undefined), [chemin])
  return w && contient(w, chemin) ? w : undefined
}
