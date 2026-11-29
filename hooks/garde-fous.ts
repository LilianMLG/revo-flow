/**
 * Les garde-fous du flow (P4, docs/rd-v4/README.md §2.3) : la politique qui dit, pour un appel d'outil, s'il lit un secret,
 * s'il détruit ce qu'on ne récupère pas, ou s'il écrit hors du dépôt. Trois familles :
 * - secrets : Read, ou une commande qui lit un fichier (cat, sed -n, head, grep…, Get-Content), sur .env et .env.* (sauf
 *   .env.example et .env.sample), *.pem, *.key, id_rsa*, id_ed25519*, .aws/credentials, .netrc, ~/.claude/*.json ;
 * - destructif : git push --force (-f, --force-with-lease, refspec +), git reset --hard, git clean -f…x, rm -r hors de la
 *   racine (ou sur la racine, /, ~, $HOME), DROP TABLE / DROP DATABASE exécuté, curl|wget … | sh ;
 * - hors-depot : Edit, Write, NotebookEdit dont le chemin est hors de la racine, sauf les scratchpads donnés et
 *   ~/.claude/revo-flow, ~/.claude/plans (que le mod et Claude Code écrivent eux-mêmes).
 * Logique pure, sans aucune référence à `$` : le verdict est rendu à l'appelant (le hook tool.call de register.tsx), qui
 * choisit d'avertir ou de refuser, et l'écrit au journal. Les commandes sont découpées par segments() de merge.ts, pas par
 * des regex sur toute la ligne ; sh -c, bash -c et eval sont suivis. Au mieux : une commande détournée peut passer, une
 * variable inconnue ($DIR) n'est pas résolue. gardeVerdict ne lève jamais : sur une analyse en échec, rien n'est signalé.
 */
import { normalizePath } from './cache/store'
import { bashReadFile } from './lib'
import { debutCommande, programme, segments } from './merge'

export type GardeFamille = 'secrets' | 'destructif' | 'hors-depot'
/** Ce que la garde a vu : la famille et le motif, en français, à montrer tel quel ; undefined si l'appel passe. */
export type GardeVerdict = { famille: GardeFamille; motif: string } | undefined
/** L'appel d'outil tel que tool.call le donne : son nom (Read, Bash, PowerShell, Edit…) et son entrée. */
export type GardeAppel = { tool: string; input: Record<string, unknown> }
/**
 * Ce que l'appelant sait : la racine du dépôt (dossier de la session), le dossier personnel, les scratchpads de la session, et
 * le shell (déduit de l'outil sinon : PowerShell → powershell). Chemins Windows ou macOS, absolus.
 */
export type GardeContexte = { racine: string; home?: string; scratchpad?: string[]; shell?: 'bash' | 'powershell' }

export const GARDE_FAMILLES: GardeFamille[] = ['secrets', 'destructif', 'hors-depot']

const ECRITURES = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])
const SHELLS_OUTILS = new Set(['Bash', 'PowerShell'])

/**
 * Le verdict de la garde pour un appel d'outil : Read (secrets), Bash et PowerShell (secrets puis destructif), Edit, Write,
 * NotebookEdit (hors dépôt) ; undefined pour tout le reste et pour un appel qui passe. Ne lève jamais.
 */
export function gardeVerdict(appel: GardeAppel, ctx: GardeContexte): GardeVerdict {
  try {
    const input = appel.input ?? {}
    if (appel.tool === 'Read') return secretVerdict(chaine(input.file_path), ctx)
    if (ECRITURES.has(appel.tool)) return horsDepotVerdict(chaine(input.file_path ?? input.notebook_path), ctx)
    if (SHELLS_OUTILS.has(appel.tool)) return commandeVerdict(chaine(input.command), { ...ctx, shell: shellDe(appel.tool, ctx) })
    return undefined
  } catch {
    return undefined
  }
}

const shellDe = (tool: string, ctx: GardeContexte): GardeContexte['shell'] => ctx.shell ?? (tool === 'PowerShell' ? 'powershell' : 'bash')

// ── Chemins ──────────────────────────────────────────────────────────────

const chaine = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
/** La clé de comparaison : « / », minuscules (le disque ignore la casse sous Windows et par défaut sous macOS). */
const cle = (p: string) => normalizePath(p).toLowerCase()
const ABSOLU = /^(?:[a-z]:)?\//i
/** Le dossier personnel en tête d'un mot : ~, $HOME, ${HOME}, $env:USERPROFILE, $env:HOME, %USERPROFILE%. */
const HOME_TETE = /^(?:~|\$\{?HOME\}?|\$env:(?:USERPROFILE|HOME)|%USERPROFILE%)(?=[\\/]|$)/i
/** Le dossier personnel seul (avec « / » ou « /* » final), quand il n'est pas connu. */
const HOME_SEUL = /^(?:~|\$\{?HOME\}?|\$env:(?:USERPROFILE|HOME)|%USERPROFILE%)[\\/]?$/i
/** Un dossier qui a tout l'air d'un dossier personnel, quand home n'est pas donné. */
const HOME_PROBABLE = /^(?:(?:[a-z]:)?\/(?:users|home)\/[^/]+|~|\$\{?home\}?)$/

const developpe = (mot: string, home?: string) => (home ? mot.replace(HOME_TETE, () => home) : mot)

/** Les « . » et « .. » d'un chemin absolu résolus ; la tête (« » ou « c: ») est gardée. */
function resoudre(p: string): string {
  const [tete = '', ...parts] = p.split('/')
  const out: string[] = []
  for (const x of parts) {
    if (x === '..') out.pop()
    else if (x && x !== '.') out.push(x)
  }
  return `${tete}/${out.join('/')}`
}

/** La clé d'un chemin absolu ; /private/tmp et /private/var de macOS valent /tmp et /var. */
const cleAbs = (p: string) => resoudre(cle(p)).replace(/^\/private\/(tmp|var)(?=\/|$)/, '/$1')

/** La clé absolue d'un chemin donné à un outil ou dans une commande (relatif : à la racine) ; undefined s'il dépend d'une variable inconnue. */
function absolu(mot: string, ctx: GardeContexte): string | undefined {
  const d = normalizePath(developpe(mot, ctx.home))
  if (!d || /^[~$%]/.test(d)) return undefined
  return cleAbs(ABSOLU.test(d) ? d : `${ctx.racine}/${d}`)
}

/** p est-il dir ou dessous ? (deux clés absolues) */
const sous = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`)

const dansScratch = (p: string, ctx: GardeContexte) =>
  (Array.isArray(ctx.scratchpad) ? ctx.scratchpad : []).some(d => chaine(d) !== '' && sous(p, cleAbs(d)))

/** dir est-il le dossier personnel ? */
const estHome = (dir: string, ctx: GardeContexte) => (ctx.home ? dir === cleAbs(ctx.home) : HOME_PROBABLE.test(dir))

// ── Secrets ──────────────────────────────────────────────────────────────

/** Les noms de fichiers de secrets, où qu'ils soient. */
const SECRET_NOM = [/^\.env(?!.*\.(?:example|sample)$)(?:\.[^/]+)?$/, /\.(?:pem|key)$/, /^id_(?:rsa|ed25519)/, /^[._]netrc$/]

/** Le chemin désigne-t-il un fichier de secrets ? Le nom, .aws/credentials, ou un *.json directement sous ~/.claude. */
export function estSecret(chemin: string, ctx: GardeContexte): boolean {
  const p = absolu(chemin, ctx) ?? cle(chemin)
  const i = p.lastIndexOf('/')
  const nom = p.slice(i + 1)
  if (SECRET_NOM.some(re => re.test(nom)) || /(?:^|\/)\.aws\/credentials$/.test(p)) return true
  const dir = p.slice(0, Math.max(i, 0))
  return nom.endsWith('.json') && dir.endsWith('/.claude') && estHome(dir.slice(0, -'/.claude'.length), ctx)
}

const secretVerdict = (chemin: string, ctx: GardeContexte): GardeVerdict =>
  chemin && estSecret(chemin, ctx) ? { famille: 'secrets', motif: `lecture du fichier de secrets « ${chemin} »` } : undefined

/** Les programmes qui lisent les fichiers qu'on leur donne (ou les sourcent). */
const LECTEURS = new Set([
  'cat', 'tac', 'head', 'tail', 'less', 'more', 'bat', 'nl', 'strings', 'xxd', 'od', 'hexdump', 'base64', 'sed', 'awk',
  'grep', 'egrep', 'fgrep', 'rg', 'get-content', 'gc', 'type', 'select-string',
])
/** Ceux dont le premier argument est un motif ou un script, pas un fichier (sauf avec -e ou -f). */
const AVEC_MOTIF = new Set(['grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'select-string'])

/** Les fichiers que lit le segment (mots non-options d'un lecteur). */
function fichiersLus(mots: string[]): string[] {
  const i = debutCommande(mots)
  const prog = programme(mots[i] ?? '')
  if (!LECTEURS.has(prog)) return []
  const args = mots.slice(i + 1).filter(m => !m.startsWith('-'))
  const motifExplicite = mots.some(m => /^(?:-e|-f|--regexp|--file)(?:=|$)/.test(m))
  return AVEC_MOTIF.has(prog) && !motifExplicite ? args.slice(1) : args
}

/** Le fichier de secrets que lit la commande : celui de bashReadFile (lib.ts), sinon celui d'un lecteur dans un segment. */
function secretLu(command: string, segs: string[][], ctx: GardeContexte): string | undefined {
  const direct = bashReadFile(command)
  const candidats = [...(direct ? [direct] : []), ...segs.flatMap(fichiersLus)]
  return candidats.find(f => estSecret(f, ctx))
}

// ── Lecture des segments ─────────────────────────────────────────────────

/** Le nom du programme du segment, après les affectations et les enveloppes (sudo, env, timeout 10…) : debutCommande et programme viennent de merge.ts. */
const programmeDe = (mots: string[]) => programme(mots[debutCommande(mots)] ?? '')

/** Les shells, et ce qui exécute un texte (eval, Invoke-Expression). */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'iex', 'invoke-expression'])
const EVAL = new Set(['eval', 'iex', 'invoke-expression'])
const OPTION_C = /^-\w*c$|^-command$/i
const PROFONDEUR_MAX = 3

/** La commande que le segment fait exécuter : l'argument de sh -c, bash -c, pwsh -Command, ou ce que suit eval. */
function argumentExecute(mots: string[]): string | undefined {
  const i = debutCommande(mots)
  const p = programme(mots[i] ?? '')
  if (EVAL.has(p)) return mots.slice(i + 1).join(' ') || undefined
  if (!SHELLS.has(p)) return undefined
  const k = mots.findIndex((m, n) => n > i && OPTION_C.test(m))
  return k > 0 ? mots[k + 1] : undefined
}

/** La commande et celles qu'elle fait exécuter (sh -c, eval), jusqu'à PROFONDEUR_MAX. */
function executes(command: string, shell: GardeContexte['shell'], profondeur = 0): string[] {
  if (profondeur > PROFONDEUR_MAX) return []
  const internes = segments(command, shell).map(argumentExecute).filter((x): x is string => !!x)
  return [command, ...internes.flatMap(x => executes(x, shell, profondeur + 1))]
}

// ── Destructif ───────────────────────────────────────────────────────────

/** Les options git qui prennent une valeur avant la sous-commande. */
const GIT_GLOBALES = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'])

function sousCommandeGit(mots: string[], i: number): { nom: string | undefined; args: string[] } {
  let j = i + 1
  while (j < mots.length && mots[j]!.startsWith('-')) j += GIT_GLOBALES.has(mots[j]!) ? 2 : 1
  return { nom: mots[j], args: mots.slice(j + 1) }
}

const FORCE = /^(?:--force(?:-with-lease)?(?:=.*)?|-[a-zA-Z]*f[a-zA-Z]*|\+.+)$/

/** git clean qui force et supprime aussi les fichiers ignorés (-x, -X), sans -n ni --dry-run. */
function cleanTotal(args: string[]): string | undefined {
  const lettres = args.filter(a => /^-[a-zA-Z]+$/.test(a)).map(a => a.slice(1)).join('')
  const force = lettres.includes('f') || args.includes('--force')
  const seche = lettres.includes('n') || args.includes('--dry-run')
  if (!force || seche || !/x/i.test(lettres)) return undefined
  return `« git clean ${args.join(' ')} » supprime les fichiers non suivis et ignorés (.env, données locales)`
}

/** git push forcé, git reset --hard, git clean -fdx. */
function regleGit(mots: string[], i: number): string | undefined {
  const { nom, args } = sousCommandeGit(mots, i)
  const force = nom === 'push' ? args.find(a => FORCE.test(a)) : undefined
  if (force) return `« git push ${force} » réécrit l'historique distant`
  if (nom === 'reset' && args.includes('--hard')) return "« git reset --hard » efface les modifications non commitées"
  return nom === 'clean' ? cleanTotal(args) : undefined
}

const RM = new Set(['rm', 'remove-item', 'ri'])
const RECURSIF_BASH = /^(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)$/
/** PowerShell accepte un préfixe d'option : -r, -rec, -Recurse (mais pas -Force). */
const RECURSIF_PS = /^-r(?:e|ec|ecu|ecur|ecurs|ecurse)?$/i

/** La cible d'un rm récursif est-elle hors de la racine (scratchpad excepté), la racine elle-même, /, ~ ou $HOME ? */
function cibleDangereuse(mot: string, ctx: GardeContexte): boolean {
  const s = mot.replace(/([\\/])\*$/, '$1').replace(/^\*$/, '.')
  const p = absolu(s, ctx)
  if (p === undefined) return HOME_SEUL.test(s)
  const r = cleAbs(ctx.racine)
  return p === r || (!sous(p, r) && !dansScratch(p, ctx))
}

/** rm -r (Remove-Item -Recurse) sur une cible dangereuse. */
function regleRm(mots: string[], i: number, ctx: GardeContexte): string | undefined {
  const recursif = ctx.shell === 'powershell' || programme(mots[i]!) !== 'rm' ? RECURSIF_PS : RECURSIF_BASH
  const args = mots.slice(i + 1)
  if (!args.some(a => recursif.test(a))) return undefined
  const cible = args.find(a => !a.startsWith('-') && cibleDangereuse(a, ctx))
  return cible === undefined ? undefined : `« ${mots.slice(i).join(' ')} » supprime « ${cible} », hors du dépôt ou le dépôt lui-même`
}

function regleSegment(mots: string[], ctx: GardeContexte): string | undefined {
  const i = debutCommande(mots)
  const p = programme(mots[i] ?? '')
  if (p === 'git') return regleGit(mots, i)
  return RM.has(p) ? regleRm(mots, i, ctx) : undefined
}

const DROP = /\bdrop\s+(?:table|database)\b/i
/** Les clients SQL : un DROP dans leur heredoc ou leur entrée est exécuté. */
const SQL = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'duckdb', 'pgcli', 'mycli', 'litecli', 'clickhouse-client', 'mongosh'])
/** Les programmes qui ne font que manipuler du texte : un message de commit ou une recherche qui cite DROP TABLE n'exécute rien. */
const TEXTE = new Set([
  'echo', 'printf', 'git', 'gh', 'glab', 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'sed', 'awk', 'head', 'tail', 'less', 'more',
  'write-output', 'write-host', 'select-string',
])

/** DROP TABLE / DROP DATABASE donné à un client SQL, ou en argument d'un programme qui n'est pas de texte. */
function regleDrop(command: string, segs: string[][]): string | undefined {
  const m = DROP.exec(command)
  if (!m) return undefined
  const execute = segs.some(s => {
    const p = programmeDe(s)
    return SQL.has(p) || (!TEXTE.has(p) && s.some(x => DROP.test(x)))
  })
  return execute ? `« ${m[0]} » supprime une table ou une base` : undefined
}

const TELECHARGEURS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod'])
/** Un téléchargement substitué dans ce qu'exécute sh -c ou eval : sh -c "$(curl …)". */
const SUBST_TELE = /(?:\$\(|`)\s*(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i

/** Le segment lance-t-il un shell qui lit son entrée (ni -c, ni script ; ou -s) ? */
function shellLecteur(mots: string[]): boolean {
  const i = debutCommande(mots)
  if (!SHELLS.has(programme(mots[i] ?? ''))) return false
  const args = mots.slice(i + 1)
  return !args.some(a => OPTION_C.test(a)) && (args.includes('-s') || args.every(a => a.startsWith('-')))
}

/** curl|wget … | sh, bash <(curl …), iwr … | iex, sh -c "$(curl …)" : un script téléchargé est exécuté sans être lu. */
function regleTelechargement(segs: string[][]): string | undefined {
  const tube = segs.some(s => TELECHARGEURS.has(programmeDe(s))) && segs.some(shellLecteur)
  const subst = segs.some(s => SUBST_TELE.test(argumentExecute(s) ?? ''))
  return tube || subst ? 'un script téléchargé est exécuté sans être lu (curl … | sh)' : undefined
}

function destructif(command: string, segs: string[][], ctx: GardeContexte): string | undefined {
  return segs.map(s => regleSegment(s, ctx)).find(Boolean) ?? regleDrop(command, segs) ?? regleTelechargement(segs)
}

// ── Commandes ────────────────────────────────────────────────────────────

function verdictTexte(command: string, ctx: GardeContexte): GardeVerdict {
  const segs = segments(command, ctx.shell)
  const lu = secretLu(command, segs, ctx)
  if (lu) return { famille: 'secrets', motif: `lecture du fichier de secrets « ${lu} »` }
  const d = destructif(command, segs, ctx)
  return d ? { famille: 'destructif', motif: d } : undefined
}

/** Le verdict d'une commande Bash ou PowerShell : la commande, puis ce qu'elle fait exécuter (sh -c, eval). */
function commandeVerdict(command: string, ctx: GardeContexte): GardeVerdict {
  if (!command) return undefined
  for (const t of executes(command, ctx.shell)) {
    const v = verdictTexte(t, ctx)
    if (v) return v
  }
  return undefined
}

// ── Hors dépôt ───────────────────────────────────────────────────────────

/** Les dossiers de ~/.claude que le mod et Claude Code écrivent eux-mêmes. */
const DOSSIERS_MOD = ['.claude/revo-flow', '.claude/plans']
const MOD_PROBABLE = /^(?:[a-z]:)?\/(?:users|home)\/[^/]+\/\.claude\/(?:revo-flow|plans)(?:\/|$)/

const dansMod = (p: string, ctx: GardeContexte) =>
  ctx.home ? DOSSIERS_MOD.some(d => sous(p, cleAbs(`${ctx.home}/${d}`))) : MOD_PROBABLE.test(p)

/** Une écriture hors de la racine, d'un scratchpad et des dossiers du mod. Sans racine connue : rien. */
function horsDepotVerdict(chemin: string, ctx: GardeContexte): GardeVerdict {
  if (!chemin || !chaine(ctx.racine)) return undefined
  const p = absolu(chemin, ctx)
  if (p === undefined || sous(p, cleAbs(ctx.racine)) || dansScratch(p, ctx) || dansMod(p, ctx)) return undefined
  return { famille: 'hors-depot', motif: `écriture hors du dépôt : « ${chemin} »` }
}
