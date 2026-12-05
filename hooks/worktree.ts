/**
 * Le worktree voisin d'un flow (v3.15) : quand toutes les écritures du flow hors de la racine tombent dans un seul autre worktree du
 * même dépôt (../router_app-1021), la porte, le rapport, la livraison et les garde-fous travaillent dans ce worktree. Les worktrees
 * viennent de `git worktree list --porcelain`, sinon d'un fichier .git dont `gitdir:` pointe sous le .git/worktrees/ de la racine.
 * Pur : ni `$` ni disque, les sorties de git et les fichiers lus viennent de l'appelant (flux/worktree-io.ts).
 */
import { normalizePath } from './cache/store'
import { relTo } from './util'

/** La clé de comparaison d'un chemin : « / », sans barre finale, minuscules (disque insensible à la casse sous Windows et macOS). */
const cle = (p: string) => normalizePath(p).toLowerCase()

/** Le chemin est-il le dossier lui-même ou dessous ? */
export const contient = (dir: string, p: string) => cle(p) === cle(dir) || cle(p).startsWith(`${cle(dir)}/`)

/** Les worktrees de `git worktree list --porcelain` (lignes « worktree <chemin> »), normalisés, le principal d'abord. */
export function parseWorktrees(out: string): string[] {
  return out
    .split(/\r?\n/)
    .filter(l => l.startsWith('worktree '))
    .map(l => normalizePath(l.slice('worktree '.length).trim()))
    .filter(Boolean)
}

/** Le fichier .git d'un worktree lié pointe-t-il sous le .git/worktrees/ de la racine (« gitdir: /repo/.git/worktrees/x ») ? */
export function gitdirSous(gitFile: string, racine: string): boolean {
  const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(gitFile)?.[1]
  return !!gitdir && contient(`${normalizePath(racine)}/.git/worktrees`, gitdir)
}

/** Les scratchpads, dossiers temporaires et dossiers de Claude Code : une écriture là ne dit rien du worktree du flow. */
const TEMPORAIRE = /\/scratchpad\/|\/\.claude\/|^(?:[a-z]:)?\/(?:private\/)?tmp\/|\/appdata\/local\/temp\/|^\/var\/folders\//i

const RACINE = '<racine>'
const TEMP = '<temp>'
const AILLEURS = '<ailleurs>'

/** Le worktree qui contient ce chemin, le plus profond (un worktree peut être rangé dans un autre). */
function proprietaire(p: string, worktrees: string[]): string | undefined {
  return worktrees.filter(w => contient(w, p)).sort((a, b) => b.length - a.length)[0]
}

type Ctx = { racine: string; principal: string | undefined; worktrees: string[] }

/** Un worktree lié, autre que celui de la racine. */
const lie = (w: string | undefined, principal: string | undefined) => (w && w !== principal ? w : undefined)

/** Où tombe une écriture : un worktree lié (son chemin), la racine, un dossier temporaire, ou ailleurs. */
function classe(p: string, ctx: Ctx): string {
  const w = proprietaire(p, ctx.worktrees)
  const autre = lie(w, ctx.principal)
  if (autre) return autre
  if (w || contient(ctx.racine, p)) return RACINE
  return TEMPORAIRE.test(p) ? TEMP : AILLEURS
}

/** La racine du projet dans le worktree : le worktree, plus le sous-dossier du projet dans son dépôt. */
function avecPrefixe(w: string, ctx: Ctx): string {
  const prefixe = ctx.principal ? relTo(ctx.principal, ctx.racine) : undefined
  return prefixe ? `${w}/${prefixe}` : w
}

/**
 * Le worktree du flow : la racine du projet dans l'autre worktree où tombent toutes les écritures du flow hors de la racine (scratchpads
 * et dossiers temporaires mis à part). undefined sans écriture dehors, avec deux worktrees, ou une écriture ailleurs : comportement d'avant.
 */
export function worktreeDuFlow(racine: string, ecritures: string[], worktrees: string[]): string | undefined {
  const wts = worktrees.map(normalizePath)
  const ctx: Ctx = { racine: normalizePath(racine), principal: proprietaire(racine, wts), worktrees: wts }
  const lieux = new Set(ecritures.map(p => classe(normalizePath(p), ctx)))
  lieux.delete(RACINE)
  lieux.delete(TEMP)
  const [w] = lieux
  return lieux.size === 1 && w !== AILLEURS ? avecPrefixe(w!, ctx) : undefined
}

/** Un worktree rangé dans le dépôt par Claude Code (.claude/worktrees/<nom>). */
const RANGE_DEDANS = /\/\.claude\/worktrees\//i

/** Une écriture hors de la racine (pas temporaire), ou dans un worktree rangé dedans ? Sinon, inutile de lister les worktrees. */
const dehors = (racine: string, p: string) => RANGE_DEDANS.test(p) || (!contient(racine, p) && !TEMPORAIRE.test(p))

/** Le flow a-t-il écrit hors de sa racine ? */
export const ecritDehors = (racine: string, ecritures: string[]) => ecritures.some(p => dehors(racine, normalizePath(p)))

/** Les dossiers où chercher un fichier .git de worktree : chaque écriture et ses parents (12 niveaux au plus), sans doublon. */
export function dossiersCandidats(ecritures: string[]): string[] {
  const out = new Set<string>()
  for (const p of ecritures.map(normalizePath)) {
    const parts = p.split('/')
    for (let n = parts.length - 1; n > 1 && n >= parts.length - 12; n--) out.add(parts.slice(0, n).join('/'))
  }
  return [...out]
}

/** « ../router_app-1021 » quand le worktree est voisin de la racine, sinon son chemin. */
export function cheminAffiche(racine: string, worktree: string): string {
  const parent = normalizePath(racine).split('/').slice(0, -1).join('/')
  const rel = relTo(parent, worktree)
  return rel ? `../${rel}` : normalizePath(worktree)
}
