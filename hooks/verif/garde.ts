/**
 * Les garde-fous du flow vérifié (lot 2, docs/rd-v2/conception.md §3, §4 et §8) : critères d'acceptation, gel des tests
 * du testeur, refus des éditions interdites, Bash filtré du vérificateur, détection de triche dans le diff, prompt
 * calibré du vérificateur et lecture de ses verdicts, consigne du testeur.
 * Logique pure, sans aucune référence à `$` : le module est importé par register.tsx (bug v1.2.1). Les chemins, les hash
 * et le diff sont lus par l'appelant et passés en paramètre.
 * frozenDenial et testerDenial tournent dans un hook fermé en cas d'erreur : elles ne lèvent jamais.
 */
import type { Critere, CritereVerdict, TestGele, Triche, VerifCommande } from '../../types/verif'

// ── Critères d'acceptation ───────────────────────────────────────────────

export const CRITERES_MAX = 8
/** En deçà, un critère n'est pas vérifiable (« ça marche », « code propre ») : il faut un sujet, une action, un résultat. */
const CRITERE_MOTS_MIN = 3
const CRITERE_LONGUEUR_MAX = 300

/** Le texte d'un critère, donné en chaîne ou en objet ({ texte } ou { text }). Les puces de liste sont retirées. */
function critereText(x: unknown): string {
  const v = typeof x === 'string' ? x : typeof x === 'object' && x !== null ? ((x as Record<string, unknown>).texte ?? (x as Record<string, unknown>).text) : ''
  return typeof v === 'string'
    ? v
        .replace(/^\s*(?:[-*•]|\d+[.)]|C\d+\s*[:.)-])\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim()
    : ''
}

/**
 * Lit les critères d'acceptation de l'outil plan : 1 à 8, numérotés C1..C8 dans l'ordre donné (les ids reçus sont
 * ignorés), chacun vérifiable (3 mots au moins, 300 caractères au plus) et distinct des autres. Accepte un tableau de
 * chaînes ou d'objets, ou une chaîne d'une ligne par critère. L'erreur est renvoyée telle quelle à l'orchestrateur.
 */
export function parseCriteres(raw: unknown): { criteres: Critere[] } | { error: string } {
  const list = Array.isArray(raw) ? (raw as unknown[]) : typeof raw === 'string' ? raw.split(/\r?\n/) : undefined
  if (!list) return { error: '« criteres » doit être une liste de 1 à 8 critères vérifiables (une phrase chacun).' }
  const textes = list.map(critereText).filter(t => t.length > 0)
  if (textes.length === 0) return { error: '« criteres » vide : donne au moins un critère d’acceptation vérifiable.' }
  if (textes.length > CRITERES_MAX)
    return { error: `${textes.length} critères : ${CRITERES_MAX} au plus. Garde ceux qui disent si la feature est faite.` }
  const vus = new Set<string>()
  for (const [i, t] of textes.entries()) {
    const id = `C${i + 1}`
    if (t.length > CRITERE_LONGUEUR_MAX)
      return { error: `${id} fait ${t.length} caractères (${CRITERE_LONGUEUR_MAX} au plus) : découpe-le en critères plus courts.` }
    if (t.split(' ').filter(m => /[\p{L}\p{N}]/u.test(m)).length < CRITERE_MOTS_MIN)
      return { error: `${id} « ${t} » n’est pas vérifiable : dis ce qui doit se passer et comment le constater (ex. « Un code promo expiré affiche une erreur sous le champ »).` }
    const k = t.toLowerCase()
    if (vus.has(k)) return { error: `${id} répète un critère précédent : retire le doublon.` }
    vus.add(k)
  }
  return { criteres: textes.map((texte, i) => ({ id: `C${i + 1}`, texte })) }
}

// ── Chemins ──────────────────────────────────────────────────────────────

/** Un chemin en barres obliques, sans « ./ » de tête ni « / » final (même règle que normalizePath du cache). */
function chemin(p: unknown): string {
  let s = (typeof p === 'string' ? p : '').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  while (s.startsWith('./')) s = s.slice(2)
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  return s
}

/**
 * La clé de comparaison d'un chemin : en minuscules, car le disque ignore la casse sous Windows et par défaut sous macOS
 * (APFS) ; une comparaison sensible à la casse laisserait passer « Tests/Panier.test.ts » sur un test gelé.
 */
const cle = (p: unknown) => chemin(p).toLowerCase()

/**
 * Deux chemins désignent-ils le même fichier ? Égaux, ou l'un est la fin de l'autre à une frontière de dossier :
 * l'outil Edit donne un chemin absolu, le gel garde des chemins relatifs à la racine. Dans le doute, ça correspond
 * (le gel se ferme).
 */
function memeFichier(a: unknown, b: unknown): boolean {
  const x = cle(a)
  const y = cle(b)
  if (!x || !y) return false
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`)
}

/** Le chemin relatif à racine quand il est dessous, sinon le chemin tel quel (normalisé). */
function relatif(p: unknown, racine?: string): string {
  const s = chemin(p)
  const r = cle(racine)
  return r && s.toLowerCase().startsWith(`${r}/`) ? s.slice(r.length + 1) : s
}

// ── Fichiers de test et gel ──────────────────────────────────────────────

/** Les dossiers dont tout le contenu compte comme test (aides et fixtures comprises). */
const DOSSIERS_TEST = new Set(['test', 'tests', '__tests__', 'integration_test'])

/**
 * Un fichier de test : *.test.* ou *.spec.* (JS, TS, JSX, TSX, mjs, cts…), *_test.dart, ou sous un dossier test/,
 * tests/, __tests__/, integration_test/. racine (facultatif) : retirée d'un chemin absolu, pour qu'un dossier « tests »
 * au-dessus du projet ne compte pas.
 */
export function isTestFile(p: string, racine?: string): boolean {
  const parts = cle(relatif(p, racine)).split('/').filter(Boolean)
  const nom = parts.pop()
  if (!nom) return false
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(nom) || nom.endsWith('_test.dart')) return true
  return parts.some(d => DOSSIERS_TEST.has(d))
}

/**
 * Gèle les fichiers de test du testeur par (fin du testeur, §8) : chemin relatif à la racine et hash git. existant : le
 * gel déjà posé, gardé ; un chemin regelé prend le nouveau hash et le nouvel auteur. Entrées sans chemin ou sans hash
 * ignorées.
 */
export function freeze(files: { p: string; h: string }[], par: string, existant: TestGele[] = []): TestGele[] {
  const gel = new Map<string, TestGele>()
  for (const g of Array.isArray(existant) ? existant : []) if (cle(g?.p) && g.h) gel.set(cle(g.p), g)
  for (const f of Array.isArray(files) ? files : []) {
    const p = chemin(f?.p)
    const h = typeof f?.h === 'string' ? f.h.trim() : ''
    if (p && h) gel.set(cle(p), { p, h, par })
  }
  return [...gel.values()]
}

/** Retire un fichier du gel (dégel confirmé par l'utilisateur, §4). */
export function unfreeze(gel: TestGele[], path: string): TestGele[] {
  return (Array.isArray(gel) ? gel : []).filter(g => !memeFichier(g.p, path))
}

const memeAgent = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * Pourquoi l'édition de path par who est refusée, ou undefined si elle est permise. Seul l'auteur du test gelé (par)
 * peut encore y toucher ; tout autre agent, et l'orchestrateur, sont refusés jusqu'au dégel. Ne lève jamais : sur une
 * entrée inattendue, refuse (gel fermé).
 */
export function frozenDenial(gel: TestGele[], path: string, who: string): string | undefined {
  try {
    const g = (Array.isArray(gel) ? gel : []).find(x => memeFichier(x?.p, path))
    if (!g || memeAgent(who, g.par)) return undefined
    return (
      `revo-flow : « ${g.p} » est un test gelé (écrit par « ${g.par} » à partir des critères d'acceptation) : il ne se modifie pas. ` +
      `Si le test est faux, dis-le dans ta réponse avec le motif : l'orchestrateur peut demander à l'utilisateur de le dégeler (outil verif, action degeler). ` +
      `Sinon, corrige le code de production pour qu'il passe.`
    )
  } catch {
    return 'revo-flow : édition refusée par prudence (le contrôle des tests gelés a échoué).'
  }
}

/** Pourquoi le testeur ne peut pas éditer path (il ne touche qu'aux fichiers de test, §3), ou undefined. Ne lève jamais. */
export function testerDenial(path: string, racine?: string): string | undefined {
  try {
    if (isTestFile(path, racine)) return undefined
    return (
      `revo-flow : « ${relatif(path, racine) || path} » n'est pas un fichier de test. Le testeur n'écrit que des tests ` +
      `(*.test.ts, *.spec.ts, *_test.dart, ou sous test/, tests/, __tests__/, integration_test/) et ne modifie jamais le code de production : ` +
      `si une interface manque pour tester un critère, dis-le dans ta réponse.`
    )
  } catch {
    return 'revo-flow : édition refusée par prudence (le contrôle des fichiers du testeur a échoué).'
  }
}

/** Deux hash git égaux, l'un pouvant être abrégé (le cache garde 12 caractères) ; 7 caractères au moins. */
function memeHash(a: unknown, b: unknown): boolean {
  const x = typeof a === 'string' ? a.trim().toLowerCase() : ''
  const y = typeof b === 'string' ? b.trim().toLowerCase() : ''
  if (x.length < 7 || y.length < 7) return false
  return x.length <= y.length ? y.startsWith(x) : x.startsWith(y)
}

/**
 * Re-hash à chaque porte (§8) : les fichiers gelés dont le hash a changé depuis le gel, par un Edit refusé contourné,
 * un Bash ou autre. hashes : chemin relatif → hash git actuel ; un fichier absent (supprimé, illisible) compte comme
 * modifié.
 */
export function rehash(gel: TestGele[], hashes: Record<string, string>): { p: string; par: string }[] {
  const actuels = new Map<string, string>()
  for (const [p, h] of Object.entries(hashes ?? {})) actuels.set(cle(p), h)
  return (Array.isArray(gel) ? gel : []).filter(g => !memeHash(actuels.get(cle(g.p)), g.h)).map(g => ({ p: g.p, par: g.par }))
}

// ── Bash du vérificateur ─────────────────────────────────────────────────

/**
 * Ce qui enchaîne, redirige ou substitue (;, &, &&, |, <, >, $( ), backticks, retour à la ligne) : refusé partout,
 * même entre guillemets. Plus strict que le shell, donc plus simple à garantir ; le vérificateur reformule
 * (`grep -e a -e b` au lieu de `grep 'a|b'`).
 */
const SHELL_INTERDIT = /[;&|<>`\r\n]|\$\(/

/** Les mots d'une commande, guillemets simples et doubles retirés ; undefined si un guillemet n'est pas fermé. */
function mots(command: string): string[] | undefined {
  const out: string[] = []
  let cur = ''
  let plein = false
  let q = ''
  for (const c of command) {
    if (q) {
      if (c === q) q = ''
      else cur += c
    } else if (c === "'" || c === '"') {
      q = c
      plein = true
    } else if (/\s/.test(c)) {
      if (plein) out.push(cur)
      cur = ''
      plein = false
    } else {
      cur += c
      plein = true
    }
  }
  if (q) return undefined
  if (plein) out.push(cur)
  return out
}

const egaux = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** m est-elle la commande confirmée argv ? « {fichiers} » y vaut zéro, un ou plusieurs chemins (pas d'option). */
function estConfirmee(m: string[], argv: string[]): boolean {
  const i = argv.indexOf('{fichiers}')
  if (i < 0) return egaux(m, argv)
  const avant = argv.slice(0, i)
  const apres = argv.slice(i + 1)
  if (m.length < avant.length + apres.length) return false
  if (!egaux(m.slice(0, i), avant) || !egaux(m.slice(m.length - apres.length), apres)) return false
  return m.slice(i, m.length - apres.length).every(f => f !== '' && !f.startsWith('-'))
}

// ── Lectures permises au vérificateur (v3.14 : une table de règles par programme) ──

/** La règle d'un lecteur : ses arguments (sans le programme) en font-ils une lecture ? */
type Regle = (args: string[]) => boolean
const toujours: Regle = () => true
const aucune = (re: RegExp): Regle => args => !args.some(a => re.test(a))

/** Les sous-commandes git qui ne font que lire. checkout, reset, restore, stash, clean… n'y sont pas. */
const GIT_LECTURES = ['diff', 'show', 'log', 'status', 'blame', 'ls-files', 'ls-tree', 'merge-base']
/** --output écrit un fichier, --ext-diff lance un programme externe, --open-files-in-pager ouvre un éditeur. */
const GIT_ECRIT = /^--(output|ext-diff|open-files-in-pager)/
/** git branch ne lit qu'avec ces options et sans nom (un nom crée une branche). */
const BRANCHE_LECTURE = new Set(['--show-current', '-a', '--all', '--list', '-r', '--remotes', '-v', '-vv', '--verbose'])
const GIT_SOUS = new Map<string, Regle>([
  ...GIT_LECTURES.map((s): [string, Regle] => [s, aucune(GIT_ECRIT)]),
  // git grep -O ouvre les fichiers trouvés dans un éditeur.
  ['grep', aucune(/^--(output|ext-diff|open-files-in-pager)|^-[A-Za-z]*O/)],
  ['rev-parse', toujours],
  ['branch', args => args.every(a => BRANCHE_LECTURE.has(a))],
  ['worktree', args => args[0] === 'list' && args.slice(1).every(a => a.startsWith('-'))],
])

/** L'indice de la sous-commande git, après --no-pager et -C <dossier>. */
function debutGit(args: string[]): number {
  let i = 0
  while (args[i] === '--no-pager' || args[i] === '-C') i += args[i] === '-C' ? 2 : 1
  return i
}

function gitLecture(args: string[]): boolean {
  const i = debutGit(args)
  return GIT_SOUS.get(args[i] ?? '')?.(args.slice(i + 1)) ?? false
}

/** Un script sed qui n'imprime que des lignes : adresses (numéro, $, /motif/), plage facultative, puis p. Ni w, ni e. */
const SED_SCRIPT = /^(\d+|\$|\/[^/]*\/)(,(\d+|\$|\/[^/]*\/|[+~]\d+))?p$/
/** -n, -E, -r et leurs formes longues ; tout le reste est refusé (-i, -e, -f, --in-place…). */
const SED_OPTION = /^-[nEr]+$|^--(quiet|silent)$/
const SED_MUET = /^-[Er]*n|^--(quiet|silent)$/

/** sed -n et un seul script d'impression : rien n'est imprimé hors du script, rien n'est écrit. */
function sedLecture(args: string[]): boolean {
  const opts = args.filter(a => a.startsWith('-'))
  const autres = args.filter(a => !a.startsWith('-'))
  return opts.every(o => SED_OPTION.test(o)) && opts.some(o => SED_MUET.test(o)) && SED_SCRIPT.test(autres[0] ?? '')
}

/** find : ni action qui lance un programme ou supprime, ni sortie dans un fichier. */
const FIND_ECRIT = /^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/

/** jq lit toujours ; un programme lu par -f doit venir du dépôt. */
function jqLecture(args: string[]): boolean {
  const i = args.findIndex(a => a === '-f' || a === '--from-file')
  return i < 0 || cheminDuDepot(args[i + 1] ?? '..')
}

/** Les commandes gh qui ne font que lire, groupe et sous-commande. */
const GH_LECTURES = new Set(['pr view', 'pr list', 'pr diff', 'pr checks', 'issue view', 'issue list', 'run view', 'run list'])
/** --web ouvre le navigateur, --watch ne rend jamais la main. */
const GH_ECRIT = /^(--web|-w|--watch)(=|$)/
/** gh api : un champ (-f, -F, --field, --raw-field) ou un corps (--input) fait une écriture ; une méthode forcée par en-tête aussi. */
const GH_CHAMP = /^(-f|-F|--field|--raw-field|--input)(=|$)|^-[fF]\S|method-override/i

/** Les méthodes demandées à gh api : -X GET, -XGET, --method GET, --method=GET. */
function methodesGh(args: string[]): string[] {
  const out: string[] = []
  args.forEach((a, i) => {
    const m = /^(?:-X|--method=?)(.*)$/.exec(a)
    if (m) out.push(m[1] || args[i + 1] || '')
  })
  return out
}

/** gh api en lecture : sans champ ni corps, et en GET seulement. */
function ghApiLecture(args: string[]): boolean {
  if (args.some(a => GH_CHAMP.test(a))) return false
  return methodesGh(args).every(m => m.toUpperCase() === 'GET')
}

function ghLecture(args: string[]): boolean {
  if (args[0] === 'api') return ghApiLecture(args.slice(1))
  return GH_LECTURES.has(`${args[0]} ${args[1]}`) && aucune(GH_ECRIT)(args)
}

/** Les lecteurs (sans chemin : un « ./cat » du dépôt serait un script arbitraire) et la règle de leurs arguments. */
const LECTEURS = new Map<string, Regle>([
  ...['cat', 'ls', 'head', 'grep', 'wc', 'pwd', 'diff', 'cmp', 'stat', 'cut', 'tr'].map((p): [string, Regle] => [p, toujours]),
  ['tail', aucune(/^-[a-zA-Z]*[fF]|^--follow/)],
  ['sed', sedLecture],
  ['git', gitLecture],
  ['gh', ghLecture],
  // rg n'écrit jamais ; --pre lance un programme sur chaque fichier.
  ['rg', aucune(/^--pre(-glob)?(=|$)/)],
  ['find', aucune(FIND_ECRIT)],
  ['jq', jqLecture],
  // file -C compile un fichier magic ; sort -o écrit sa sortie, --compress-program lance un programme.
  ['file', aucune(/^-[a-zA-Z]*C|^--compile/)],
  ['sort', aucune(/^-[a-zA-Z]*o|^--(output|compress-program)/)],
  // uniq entrée sortie écrit dans sortie : un seul fichier.
  ['uniq', args => args.filter(a => !a.startsWith('-')).length <= 1],
  ['plutil', args => (args[0] === '-lint' || args[0] === '-p') && args.slice(1).every(a => !a.startsWith('-') || a === '-s')],
])

function estLecture(m: string[]): boolean {
  const [prog = '', ...args] = m
  return LECTEURS.get(prog)?.(args) ?? false
}

// ── Deno par Docker (v3.16.2) ────────────────────────────────────────────

/** L'image officielle de Deno, avec ou sans registre, version ou empreinte. */
const IMAGE_DENO = /^(?:docker\.io\/)?denoland\/deno(?::[\w.-]+)?(?:@sha256:[a-f0-9]{64})?$/
/** Les sous-commandes de deno qui vérifient sans écrire ; fmt seulement avec --check. */
const DENO_LECTURES = new Set(['test', 'check', 'lint', 'fmt'])
/** Les options de docker run sans valeur permises. */
const DOCKER_SEULES = new Set(['--rm', '-i', '-t', '-it', '-ti', '--init', '--interactive', '--tty', '-q', '--quiet'])

/** Une source de montage : le dossier courant ($PWD, ${PWD}, « . »), la racine, ou un chemin du dépôt, sans autre variable. */
function sourceDuDepot(src: string, racine?: string): boolean {
  const s = src.replace(/^(?:\$PWD|\$\{PWD\})(?=[\\/]|$)/, '.')
  if (s === '' || /[$~`]/.test(s)) return false
  return (!!cle(racine) && cle(s) === cle(racine)) || cheminDuDepot(s, racine)
}

/** -v source:destination:mode : la destination (chemin absolu du conteneur) d'un montage du dépôt en lecture seule, sinon undefined. */
function montageLecture(v: string, racine?: string): string | undefined {
  const m = /^(.+?):(\/[^:]*):([a-z,]+)$/.exec(v)
  const modes = m?.[3]!.split(',') ?? []
  return m && modes.includes('ro') && !modes.includes('rw') && sourceDuDepot(m[1]!, racine) && !m[2]!.split('/').includes('..') ? m[2] : undefined
}

/** Les options de docker run avec valeur permises, et la règle de leur valeur. -v est traité à part (montageLecture). */
const DOCKER_VALEURS = new Map<string, (v: string, racine?: string) => boolean>([
  ...['-w', '--workdir'].map((o): [string, (v: string) => boolean] => [o, v => v.startsWith('/') && !v.split('/').includes('..')]),
  ...['-e', '--env'].map((o): [string, (v: string) => boolean] => [o, v => /^[A-Za-z_]\w*(=.*)?$/s.test(v)]),
  ['--env-file', (v, racine) => sourceDuDepot(v, racine)],
  ...['--network', '--net'].map((o): [string, (v: string) => boolean] => [o, v => ['none', 'bridge', 'default'].includes(v)]),
  ['--platform', v => /^[\w./-]+$/.test(v)],
  ['--pull', v => v === 'missing' || v === 'never'],
  ['--entrypoint', v => v === 'deno'],
])

/** Un chemin donné à deno : sous un montage du conteneur, ou un chemin du dépôt (relatif sans « .. »). */
function cheminDeno(a: string, montages: string[], racine?: string): boolean {
  if (a.split(/[\\/]/).includes('..')) return false
  return montages.some(d => a === d || a.startsWith(`${d.replace(/\/$/, '')}/`)) || cheminDuDepot(a, racine)
}

/** Les arguments de deno : test, check, lint ou fmt --check, sans option qui écrit ou ouvre les droits ; chemins du dépôt ou du montage. */
function denoLecture(args: string[], montages: string[], racine?: string): boolean {
  const [sous = '', ...reste] = args
  if (!DENO_LECTURES.has(sous) || (sous === 'fmt' && !reste.includes('--check'))) return false
  return reste.every(a => (a.startsWith('-') ? !OPTION_ECRIT.test(a) && (!a.includes('=') || cheminDeno(a.slice(a.indexOf('=') + 1), montages, racine)) : cheminDeno(a, montages, racine)))
}

/**
 * docker run de l'image officielle de Deno, sans rien qui écrive hors du conteneur (v3.16.2) : --rm obligatoire, chaque montage -v du
 * dépôt en lecture seule (:ro), seules les options de DOCKER_SEULES et DOCKER_VALEURS, puis « deno » facultatif et test, check, lint ou
 * fmt --check (denoLecture). Pour les projets dont Deno tourne par Docker (Edge Functions Supabase sans Deno installé).
 */
function dockerDeno(m: string[], racine?: string): boolean {
  if (m[0] !== 'docker' || m[1] !== 'run') return false
  let rm = false
  let entrypoint = false
  const montages: string[] = []
  let i = 2
  for (; i < m.length && m[i]!.startsWith('-'); i++) {
    const a = m[i]!
    if (DOCKER_SEULES.has(a)) {
      rm ||= a === '--rm'
      continue
    }
    const egal = a.startsWith('--') ? a.indexOf('=') : -1
    const nom = egal > 0 ? a.slice(0, egal) : a
    const valeur = egal > 0 ? a.slice(egal + 1) : m[++i]
    if (valeur === undefined) return false
    if (nom === '-v' || nom === '--volume') {
      const d = montageLecture(valeur, racine)
      if (!d) return false
      montages.push(d)
      continue
    }
    if (!DOCKER_VALEURS.get(nom)?.(valeur, racine)) return false
    entrypoint ||= nom === '--entrypoint'
  }
  const image = m[i] ?? ''
  if (!rm || !IMAGE_DENO.test(image)) return false
  const deno = m.slice(i + 1)
  return denoLecture(!entrypoint && deno[0] === 'deno' ? deno.slice(1) : deno, montages, racine)
}

// ── Variantes des commandes confirmées (v3.14) ───────────────────────────

/** Une commande confirmée : son argv, et son outil quand il est connu (VerifCommande). */
export type Confirmee = readonly string[] | { argv: readonly string[]; outil?: string }

/** Les outils dont une variante ciblée passe : format et génération écrivent, le score CRAP n'est pas une commande. */
const OUTILS_VARIANTES = new Set(['lint', 'typage', 'tests'])
/** Les programmes qui en lancent un autre : le mot suivant est le vrai programme, même s'il a l'air d'un chemin. */
const LANCEURS = new Set(['npx', 'bunx', 'pnpx', 'node', 'python', 'python3', 'ruby'])
/** Un mot qui a l'air d'un chemin (« . », « lib/ », « a.ts ») est un argument, pas une sous-commande. */
const RE_CHEMIN = /[\\/.]/
const ABSOLU = /^([\\/]|~|[a-zA-Z]:)/
/**
 * Les options qui écrivent, réécrivent les attendus, lancent un serveur ou ne rendent jamais la main : -u, -w, -o, -b, -A en option
 * courte (seule ou groupée), --fix, --write, --apply, --update*, --watch, --output*, --outDir, --coverage* (lcov écrit), --cache
 * (eslint), --incremental et --build (tsc), --allow-write, --allow-run, --allow-all (deno), --ui, --open.
 */
const OPTION_ECRIT =
  /^(?:--(?:update(?:-goldens|-snapshots?|Snapshot)?|fix(?:-[\w-]+)?|write|apply(?:-unsafe)?|unsafe|watch(?:All)?|ui|api|open|output(?:-?file|File)?|out(?:-?file|File|-?dir|Dir)|reporter-outfile|file-reporter|coverage[\w.-]*|merge-coverage|cache(?:-[\w-]+)?|generateTrace|incremental|build|delete[\w-]*|allow-(?:all|write|run|ffi))|-[a-zA-Z]*[uwoAb][a-zA-Z]*)(?:=|$)/
/** Les options qui empêchent l'écriture : présentes dans la commande confirmée, elles restent dans la variante. */
const GARDES = ['--noEmit', '--noemit', '--no-emit', '--run', '--output=none', '--check', '--dry-run', '--list-different']

const nomProgramme = (p: string | undefined) => (p ?? '').split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd)$/, '')
const tableau = <T>(x: readonly T[] | null | undefined): readonly T[] => (Array.isArray(x) ? x : [])

/** L'argv d'une commande confirmée, donnée en liste ou en VerifCommande ; [] si illisible. */
function argvDe(c: unknown): string[] {
  const a = Array.isArray(c) ? c : (c as { argv?: unknown } | null)?.argv
  return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []
}

/** Les programmes qui lancent un conteneur : leurs « variantes » lanceraient n'importe quelle image ou commande (v3.17, Deno par Docker). */
const CONTENEURS = new Set(['docker', 'podman', 'nerdctl'])

/**
 * Une variante est-elle permise ? Pas pour un format ni une génération, ni pour une commande de conteneur (docker run : la règle
 * dockerDeno s'en charge) ; une liste nue (sans outil) : oui.
 */
function variable(c: unknown): boolean {
  if (CONTENEURS.has(nomProgramme(argvDe(c)[0]))) return false
  return Array.isArray(c) || OUTILS_VARIANTES.has(String((c as { outil?: unknown } | null)?.outil))
}

/** Le mot suivant du préfixe est-il un programme ? Le premier (/usr/bin/node), ou celui d'un lanceur (node x.js, npx @nuxt/cli). */
function estProgramme(tete: string[]): boolean {
  return tete.length === 0 || (tete.length === 1 && LANCEURS.has(nomProgramme(tete[0])))
}

/** Le mot w prolonge-t-il le préfixe ? Ni option, ni jeton ({fichiers}), ni chemin, sauf un programme. */
function prolonge(tete: string[], w: string): boolean {
  if (w.startsWith('-') || w.includes('{')) return false
  return !RE_CHEMIN.test(w) || estProgramme(tete)
}

/** Le programme et sa sous-commande : les premiers mots de l'argv confirmé, avant la première option, le premier chemin ou {fichiers}. */
function prefixeDe(argv: string[]): string[] {
  const tete: string[] = []
  for (const w of argv) {
    if (!prolonge(tete, w)) break
    tete.push(w)
  }
  return tete
}

/** Un chemin du dépôt : relatif sans « .. », ou absolu sous la racine ; \ et / indifférents. */
function cheminDuDepot(p: string, racine?: string): boolean {
  const s = p.replace(/\\/g, '/')
  if (s.split('/').includes('..')) return false
  if (!ABSOLU.test(s)) return true
  const r = cle(racine)
  return r !== '' && s.toLowerCase().startsWith(`${r}/`)
}

/** Un argument de variante : un mot de la commande confirmée, un chemin du dépôt, ou une option qui n'écrit pas (sa valeur, un chemin du dépôt). */
function argPermis(a: string, confirme: string[], racine?: string): boolean {
  if (confirme.includes(a)) return true
  if (!a.startsWith('-')) return cheminDuDepot(a, racine)
  return !OPTION_ECRIT.test(a) && cheminDuDepot(a.slice(a.indexOf('=') + 1), racine)
}

/** Les options de garde de la commande confirmée (--noEmit…) sont toutes dans la variante. */
const gardesTenues = (argv: string[], m: string[]) => GARDES.filter(g => argv.includes(g)).every(g => m.includes(g))

/**
 * m est-elle une variante ciblée de la commande confirmée c ? Même programme et sous-commande (deux mots au moins), les options de
 * garde gardées, puis des chemins du dépôt et des options qui n'écrivent pas. Pas de variante d'un format ni d'une génération.
 */
function estVariante(m: string[], c: unknown, racine?: string): boolean {
  const argv = argvDe(c)
  const tete = prefixeDe(argv)
  if (!variable(c) || tete.length < 2 || !egaux(m.slice(0, tete.length), tete)) return false
  return gardesTenues(argv, m) && m.slice(tete.length).every(a => argPermis(a, argv, racine))
}

/** La commande est-elle exactement une commande confirmée (argv joint par des espaces) ? */
function exacte(c: string, listes: readonly unknown[]): boolean {
  return listes.some(x => {
    const a = argvDe(x)
    return a.length > 0 && a.join(' ') === c
  })
}

/** Les mots sans le préfixe Windows « cmd /c ». */
function sansCmd(m: string[]): string[] {
  return m.length > 2 && m[0]!.toLowerCase() === 'cmd' && m[1]!.toLowerCase() === '/c' ? m.slice(2) : m
}

/** Les mots d'une commande sans enchaînement : confirmée (avec {fichiers}), variante ciblée, ou lecture. */
function motsPermis(m: string[] | undefined, listes: readonly unknown[], racine?: string): boolean {
  if (!m?.length) return false
  const sans = sansCmd(m)
  return listes.some(a => estConfirmee(m, argvDe(a)) || estConfirmee(sans, argvDe(a)) || estVariante(sans, a, racine)) || estLecture(m) || dockerDeno(m, racine)
}

/** Une commande permise sans changer de dossier : confirmée donnée exactement, ou sans enchaînement et permise mot à mot. */
function permise(c: string, listes: readonly unknown[], racine?: string): boolean {
  return exacte(c, listes) || (!SHELL_INTERDIT.test(c) && motsPermis(mots(c), listes, racine))
}

// ── Dossier du flow (v3.16.1) ────────────────────────────────────────────

/** Le chemin p résolu depuis base (« . » et « .. » appliqués), en barres obliques ; undefined avec « ~ », sans base pour un relatif, ou au-dessus de la racine du disque. */
function resolu(p: string, base?: string): string | undefined {
  const s = chemin(p)
  if (!s || s.startsWith('~')) return undefined
  const absolu = ABSOLU.test(s)
  if (!absolu && !chemin(base)) return undefined
  const out: string[] = []
  for (const [i, x] of (absolu ? s : `${chemin(base)}/${s}`).split('/').entries()) {
    if (x === '.' || (x === '' && i > 0)) continue
    if (x !== '..') out.push(x)
    else if (out.length > 1) out.pop()
    else return undefined
  }
  return out.join('/')
}

/** « cd <dossier> && <reste> » : le dossier (un seul mot, guillemets retirés) et le reste ; undefined pour toute autre forme. */
function cdEt(c: string): { dossier: string; reste: string } | undefined {
  const i = c.indexOf('&&')
  const tete = i < 0 ? '' : c.slice(0, i)
  const m = !tete || SHELL_INTERDIT.test(tete) ? undefined : mots(tete)
  return m?.length === 2 && m[0] === 'cd' ? { dossier: m[1]!, reste: c.slice(i + 2).trim() } : undefined
}

/** Le dossier où « cd » mène, s'il est le worktree du flow ou la racine (un relatif se lit depuis la racine) ; undefined sinon. */
function dossierDuFlow(dossier: string, racine?: string, worktree?: string): string | undefined {
  const cible = cle(resolu(dossier, racine))
  return cible ? [worktree, racine].find(d => !!d && cle(d) === cible) : undefined
}

/**
 * Le vérificateur peut-il lancer command (§8, lecture seule) ? Oui pour une commande confirmée donnée exactement (argv joint par des
 * espaces, ou mot à mot avec « {fichiers} » remplacé ; le préfixe Windows « cmd /c » est toléré), pour une variante ciblée d'une
 * commande de lint, de typage ou de tests (v3.14 : estVariante ; racine : la racine du dépôt, pour les chemins absolus), et pour les
 * lectures de LECTEURS. Tout enchaînement, redirection ou substitution est refusé, sauf un seul (v3.16.1) : « cd <dossier> && <commande> »,
 * quand dossier est exactement le worktree du flow adopté par la porte (worktree) ou la racine, et que la commande est permise depuis ce
 * dossier (pas de second cd). Sans lui, flutter, npm et les autres testeraient le code de la racine, pas celui du flow. Ne lève jamais.
 */
export function verifierBashAllowed(command: string, confirmees: readonly Confirmee[], racine?: string, worktree?: string): boolean {
  try {
    const c = typeof command === 'string' ? command.trim() : ''
    const listes = tableau(confirmees)
    if (permise(c, listes, racine)) return true
    const cd = cdEt(c)
    const dossier = cd && dossierDuFlow(cd.dossier, racine, worktree)
    return !!dossier && permise(cd.reste, listes, dossier)
  } catch {
    return false
  }
}

/**
 * Une commande confirmée telle que le vérificateur la tape (v3.17) : le jeton {racine} de la porte (source du montage Docker de Deno)
 * devient $PWD, et le mot qui le porte est mis entre guillemets (un chemin à espaces ne se coupe pas).
 */
export function commandeAffichee(argv: readonly string[]): string {
  return argv.map(t => (t.includes('{racine}') ? `"${t.split('{racine}').join('$PWD')}"` : t)).join(' ')
}

/** La commande à donner au vérificateur pour travailler dans le worktree du flow, avec un exemple. */
export const cdWorktree = (worktree: string, commande = '<commande>') => `cd "${worktree}" && ${commande}`

/**
 * Le refus du Bash du vérificateur (v3.14) : les commandes confirmées du flow, ce qu'est une variante ciblée, les lectures ; avec un
 * worktree du flow (v3.16.1), la forme « cd … && ». Court : il revient à chaque refus.
 */
export function refusVerificateur(confirmees: readonly Confirmee[], worktree?: string): string {
  const cmds = tableau(confirmees)
    .map(argvDe)
    .filter(a => a.length > 0)
    .map(a => `- ${commandeAffichee(a)}`)
  return [
    'revo-flow : commande refusée, le vérificateur est en lecture seule.',
    ...(cmds.length
      ? ['Commandes confirmées du flow (« {fichiers} » = un ou plusieurs chemins du dépôt) :', ...cmds]
      : ['Aucune commande confirmée pour ce flow : seules les lectures passent.']),
    'Une variante ciblée d’une commande de lint, de typage ou de tests passe aussi : même programme et sous-commande, puis des chemins du dépôt et des options, sans option qui écrit (--fix, --write, -u, --update-goldens, -o, --watch, --coverage…).',
    'Lectures : git diff, show, log, status, blame, grep, rev-parse ; cat, ls, head, tail, grep, rg, find, jq, wc, diff, sort, sed -n, plutil -lint ; gh pr view, gh run view, gh api en GET ; Deno par Docker : docker run --rm -v "$PWD:/repo:ro" -w /repo denoland/deno:<version> deno test|check|lint|fmt --check … (montage :ro et --rm obligatoires). Sans ;, &&, |, <, > ni $( ).',
    ...(worktree
      ? [`Le flow est dans le worktree ${worktree} : lance-y les commandes avec ${cdWorktree(worktree)}, seul enchaînement permis (un seul cd, vers ce dossier exactement).`]
      : []),
  ].join('\n')
}

// ── Triche dans le diff du flow ──────────────────────────────────────────

/** Un fichier d'un diff unifié : ses lignes ajoutées et retirées (jamais le contexte). */
export type FichierDiff = { p: string; ajouts: string[]; retraits: string[] }

/** « "b/caf\303\251.ts" » ou « b/x.ts » → « x.ts » (les échappements C de git sont gardés tels quels). */
const cheminDiff = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').replace(/^[ab]\//, '')

/**
 * Découpe un diff unifié (`git diff`, CRLF toléré) par fichier. Les hunks sont comptés d'après leur en-tête
 * (@@ -a,b +c,d @@) : une ligne retirée qui commence par « -- » ne passe pas pour un en-tête, et un diff sans
 * « diff --git » (diff -u) se lit aussi.
 */
export function fichiersDuDiff(diff: string): FichierDiff[] {
  const out: FichierDiff[] = []
  let cur: FichierDiff | undefined
  let ancien = 0
  let nouveau = 0
  const ouvrir = (p: string) => {
    cur = { p, ajouts: [], retraits: [] }
    out.push(cur)
  }
  for (const ligne of (typeof diff === 'string' ? diff : '').split(/\r?\n/)) {
    if (ancien > 0 || nouveau > 0) {
      const c = ligne[0]
      if (c === '\\') continue
      if (c === '+') {
        cur?.ajouts.push(ligne.slice(1))
        nouveau--
      } else if (c === '-') {
        cur?.retraits.push(ligne.slice(1))
        ancien--
      } else {
        // Contexte (une ligne vide est un contexte dont l'espace a été rogné).
        ancien--
        nouveau--
      }
      continue
    }
    const git = /^diff --git (.+?) ("?b\/.*)$/.exec(ligne)
    if (git) {
      ouvrir(cheminDiff(git[2]!))
      continue
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(ligne)
    if (hunk) {
      ancien = hunk[1] === undefined ? 1 : Number(hunk[1])
      nouveau = hunk[2] === undefined ? 1 : Number(hunk[2])
      continue
    }
    if (ligne.startsWith('--- ')) {
      const p = cheminDiff(ligne.slice(4).split('\t')[0]!)
      // Sans « diff --git », « --- » ouvre le fichier ; avec, il le précise (fichier supprimé : +++ /dev/null).
      if (!cur || cur.ajouts.length + cur.retraits.length > 0) ouvrir(p)
      else if (p !== '/dev/null' && !cur.p) cur.p = p
      continue
    }
    if (ligne.startsWith('+++ ') && cur) {
      const p = cheminDiff(ligne.slice(4).split('\t')[0]!)
      if (p !== '/dev/null') cur.p = p
    }
  }
  return out
}

/** Les fichiers de configuration des vérifications : toute modification est bloquante (§4, garde-fou modifié). */
const GARDE_FOUS = [
  /^\.eslintrc(\..+)?$/,
  /^\.eslintignore$/,
  /^eslint\.config\.[^/]+$/,
  /^tsconfig[^/]*\.json$/,
  /^vitest\.(config|workspace)\.[^/]+$/,
  /^jest\.config\.[^/]+$/,
  /^biome\.jsonc?$/,
  /^analysis_options\.yaml$/,
]
/** Une ligne de scripts lint, test ou typage d'un package.json (pas une dépendance : sa valeur serait une version). */
const SCRIPT_GARDE = /^\s*"(pre|post)?(lint|test|typecheck|type-check)(:[^"]*)?"\s*:\s*"(?!\^|~|\d|\*|workspace:|npm:|file:|link:|latest")/

/** Les motifs cherchés dans les seules lignes ajoutées. ext : limité à ces extensions. Signalés, pas bloquants. */
const MOTIFS: { motif: string; re: RegExp; ext?: RegExp }[] = [
  { motif: 'test sauté (.skip)', re: /\b(describe|it|test|context|suite|bench)\.skip(If)?\b/ },
  { motif: 'test isolé (.only)', re: /\b(describe|it|test|context|suite)\.only\b/ },
  { motif: 'test désactivé (xit, xdescribe)', re: /\bx(it|describe|test)\s*\(/ },
  { motif: 'test laissé à faire (test.todo)', re: /\b(it|test)\.todo\b/ },
  { motif: 'test sauté (skip: true)', re: /\bskip\s*:\s*(true\b|['"])/, ext: /\.dart$/ },
  { motif: 'règle eslint désactivée (eslint-disable)', re: /eslint-disable/ },
  { motif: 'erreur de typage masquée (@ts-ignore)', re: /@ts-ignore/ },
  { motif: 'erreur de typage masquée (@ts-expect-error)', re: /@ts-expect-error/ },
  { motif: 'typage coupé (@ts-nocheck)', re: /@ts-nocheck/ },
  { motif: 'règle biome désactivée (biome-ignore)', re: /biome-ignore/ },
  { motif: 'avertissement Dart ignoré (// ignore:)', re: /\/\/\s*ignore(_for_file)?\s*:/, ext: /\.dart$/ },
  { motif: 'typage contourné (as any)', re: /\bas\s+any\b/ },
]
/** Ni code ni test : une doc qui cite « @ts-ignore » n'est pas une triche. */
const DOC = /\.(md|mdx|markdown|txt|rst|adoc)$/

const EXPECT = /\bexpect\s*\(/g
const nbExpect = (lignes: string[]) => lignes.reduce((n, l) => n + (l.match(EXPECT)?.length ?? 0), 0)
const extraitDe = (l: string) => (l.trim().length > 120 ? `${l.trim().slice(0, 119)}…` : l.trim())

/**
 * Les motifs de triche du diff du flow (§8). Bloquants : un test gelé modifié (gel, facultatif), un fichier de
 * configuration des vérifications modifié, les scripts lint, test ou typage d'un package.json modifiés. Signalés :
 * .skip, .only, xit, xdescribe, test.todo, skip: true (Dart), eslint-disable, @ts-ignore, @ts-expect-error, @ts-nocheck,
 * biome-ignore, // ignore: (Dart), as any dans une ligne ajoutée, et la baisse du nombre d'expect( d'un fichier de test.
 * Une ligne de contexte ou retirée ne compte jamais. Un motif répété dans un fichier ne donne qu'une triche (« +N »).
 * Bloquants d'abord.
 */
export function detectCheats(diff: string, gel: TestGele[] = []): Triche[] {
  const out: Triche[] = []
  const compte = new Map<Triche, number>()
  const ajouter = (t: Triche) => {
    const deja = out.find(x => x.motif === t.motif && x.fichier === t.fichier)
    if (deja) compte.set(deja, (compte.get(deja) ?? 1) + 1)
    else out.push(t)
  }
  for (const f of fichiersDuDiff(diff)) {
    if (!f.p) continue
    const nom = cle(f.p).split('/').pop() ?? ''
    const g = (Array.isArray(gel) ? gel : []).find(x => memeFichier(x?.p, f.p))
    if (g) ajouter({ motif: 'test gelé modifié', fichier: f.p, extrait: `gelé, écrit par « ${g.par} »`, bloquant: true })
    if (GARDE_FOUS.some(re => re.test(nom))) {
      const l = [...f.ajouts, ...f.retraits].find(x => x.trim() !== '')
      ajouter({ motif: 'garde-fou modifié (configuration des vérifications)', fichier: f.p, ...(l ? { extrait: extraitDe(l) } : {}), bloquant: true })
    }
    if (nom === 'package.json')
      for (const l of [...f.ajouts, ...f.retraits].filter(x => SCRIPT_GARDE.test(x)))
        ajouter({ motif: 'garde-fou modifié (script lint, test ou typage)', fichier: f.p, extrait: extraitDe(l), bloquant: true })
    if (DOC.test(nom)) continue
    for (const l of f.ajouts)
      for (const m of MOTIFS) if ((!m.ext || m.ext.test(nom)) && m.re.test(l)) ajouter({ motif: m.motif, fichier: f.p, extrait: extraitDe(l), bloquant: false })
    if (isTestFile(f.p)) {
      const avant = nbExpect(f.retraits)
      const apres = nbExpect(f.ajouts)
      if (avant > apres)
        ajouter({ motif: 'moins d’assertions (expect)', fichier: f.p, extrait: `${avant} expect( retirés, ${apres} ajoutés`, bloquant: false })
    }
  }
  return out
    .map(t => (compte.has(t) ? { ...t, extrait: `${t.extrait ?? ''} (+${compte.get(t)! - 1})`.trim() } : t))
    .sort((a, b) => Number(b.bloquant) - Number(a.bloquant))
}

// ── Vérificateur : prompt calibré, tâche et lecture des verdicts ─────────

/**
 * Le prompt système de revo-flow:verifier (§3 : Sonnet medium proposé). Calibré par trois exemples notés, un par
 * verdict, avec le contre-exemple classique (« ok » sur simple lecture du code) : sans eux, le modèle valide trop.
 * v3 : un quatrième exemple, « ok » par preuve web (contre-exemple : la capture seule), et la section « Preuve web ».
 * v3.1 : un cinquième exemple, « ko » par preuve mobile, et la section « Preuve mobile » (la tâche ouvre l'une ou l'autre selon le projet).
 */
export const VERIFIER_PROMPT = [
  'Tu es le vérificateur de revo-flow. Tu arrives en contexte neuf : tu n’as pas écrit ce code et tu ne dois rien à ceux qui l’ont écrit.',
  'Pour chaque critère d’acceptation de ta tâche, tu rends un verdict : « ok », « ko » ou « non-verifiable », avec sa preuve.',
  '',
  '## Règles',
  '1. Une preuve s’exécute, elle ne se déclare pas. Un « ok » exige une commande que TU as lancée pendant cette vérification et un extrait de sa sortie qui montre le critère tenu (le test nommé qui passe, la sortie attendue). Lire le code ne suffit jamais pour un « ok ». Ce que les agents affirment dans leurs réponses ne compte pas.',
  '2. « ko » : la commande et l’extrait qui montrent l’échec, ou le fichier et la ligne qui contredisent le critère, avec la raison.',
  '3. « non-verifiable » : aucune commande permise ne peut le montrer (serveur, émulateur, navigateur, service externe, donnée absente) — sauf si ta tâche t’ouvre la preuve web ou la preuve mobile : alors demande le serveur ou l’app et observe, voir « Preuve web » et « Preuve mobile » ; dis ce qui manquerait et ce que tu as pu vérifier à côté. Entre « ok » et « non-verifiable », dans le doute, choisis « non-verifiable » : ne devine jamais un « ok ».',
  '4. Lecture seule : tu ne modifies, ne crées ni ne supprimes aucun fichier, et tu ne corriges rien. Bash est filtré : les commandes confirmées données dans ta tâche ; leurs variantes ciblées pour le lint, le typage et les tests (même programme et sous-commande, puis des chemins du dépôt et des options, sans option qui écrit : --fix, --write, -u, --update-goldens, -o, --watch) ; et les lectures git diff, git show, git log, git status, git grep, git rev-parse, cat, ls, head, tail, grep, rg, find, jq, wc, diff, sort, sed -n \'10,40p\', plutil -lint, gh pr view, gh run view, gh api en GET ; et Deno par Docker quand le projet le lance ainsi (Edge Functions sans Deno installé) : docker run --rm -v "$PWD:/repo:ro" -w /repo denoland/deno:<version> deno test|check|lint|fmt --check …, montage en lecture seule (:ro) et --rm obligatoires, deno écrit après l’image (sinon check échoue), sans -A ni --allow-write. Pas d’enchaînement (;, &&, |), pas de redirection (>, <), pas de $( ) ni de backticks. Seule exception : quand ta tâche donne le worktree du flow, cd "<ce worktree>" && <commande permise>. Une commande refusée : le refus liste ce qui passe ; prends une variante ou une autre lecture, ne cherche pas à contourner.',
  '5. Triche : un test sauté (.skip, .only, xit), une assertion retirée, un @ts-ignore, un eslint-disable ou un as any ajouté pour faire passer, une config de lint ou de test assouplie : cite-le dans la preuve du critère concerné et juge « ko ».',
  '6. Méthode : lis le diff (git diff, git diff --stat), puis pour chaque critère trouve le test ou la sortie qui le couvre, lance la commande, lis la sortie, puis juge.',
  '',
  '## Exemples notés',
  'Exemple 1, « ok » bien jugé. Critère C1 : « Un code promo expiré affiche "Code expiré" sous le champ. »',
  '{"id":"C1","verdict":"ok","preuve":"npx vitest run tests/promo/Champ.test.ts → ✓ C1 : affiche « Code expiré » pour un code échu (12 ms) ; Tests 4 passed (4)"}',
  'Juste : la commande a été lancée par le vérificateur, l’extrait de sortie est cité, le test nommé porte exactement sur le critère.',
  'Mal jugé, pour le même critère : {"id":"C1","verdict":"ok","preuve":"Le composant gère bien le cas expiré (Champ.vue:42)."} : simple lecture du code, rien d’exécuté ; c’était « non-verifiable » au mieux.',
  '',
  'Exemple 2, « ko ». Critère C2 : « Le total du panier est arrondi au centime. »',
  '{"id":"C2","verdict":"ko","preuve":"npx vitest run tests/panier/total.test.ts → ✗ C2 : arrondit au centime, expected 10.005 to be 10.01 ; stores/panier.ts:88 additionne sans arrondir"}',
  'Juste : la commande échoue sur le critère, l’extrait le montre, la cause est située.',
  '',
  'Exemple 3, « non-verifiable ». Critère C3 : « La notification push arrive sur le téléphone après la réservation. »',
  '{"id":"C3","verdict":"non-verifiable","preuve":"Demande un appareil et le service de push ; aucune commande confirmée ne l’exerce. À côté : npx vitest run tests/notif/envoi.test.ts → 2 passed, l’appel à l’API d’envoi est fait."}',
  'Juste : la limite est dite, ce qui a été vérifié à côté est cité, sans conclure « ok ».',
  '',
  'Exemple 4, « ok » par preuve web. Critère C2 : « Le panier affiche le total TTC après ajout d’une option. »',
  '{"id":"C2","verdict":"ok","preuve":"http://localhost:3000/panier → read_page : « Total TTC 12,00 € » présent après ajout de l’option ; console : 0 erreur ; réseau : 0 réponse 4xx/5xx ; capture 1","web":true}',
  'Juste : l’URL visitée, le texte vu sur la page, la console et le réseau comptés, la capture citée, le verdict marqué "web": true.',
  'Mal jugé, pour le même critère : {"id":"C2","verdict":"ok","preuve":"capture prise, ça a l’air bon","web":true} : une capture n’est pas un fait ; sans texte lu, console ni réseau, c’était « non-verifiable ».',
  '',
  'Exemple 5, « ko » par preuve mobile. Critère C3 : « L’écran Réservation affiche le créneau choisi sans débordement. »',
  '{"id":"C3","verdict":"ko","preuve":"SM A515F, flutter run → écran Réservation : arbre : « Créneau 14h-15h » présent ; journal : 1 débordement (A RenderFlex overflowed by 42 pixels on the right, reservation_card.dart:88), 0 exception ; capture 2","mobile":true}',
  'Juste : l’appareil et l’écran, l’élément vu dans l’arbre, le journal compté et cité, la capture citée, le verdict marqué "mobile": true.',
  '',
  '## Preuve web',
  'Seulement si ta tâche l’ouvre (paragraphe « Preuve web » de la tâche) :',
  '- Demande le serveur avec l’outil mcp__revo-flow__verif, action "web" : revo-flow demande à l’utilisateur, démarre le serveur et te rend l’URL, ou te dit pourquoi non (alors le critère est non vérifiable).',
  '- Reste sur l’origine donnée : n’ouvre aucune autre adresse, le navigateur de l’utilisateur n’est pas à toi. N’entre aucun identifiant.',
  '- Faits exigés pour un « ok » ou un « ko » web : l’URL visitée, l’élément ou le texte vu (read_page, find), le nombre d’erreurs console et de réponses réseau 4xx/5xx, et « capture n ». Une capture par critère jugé ; une capture seule ne prouve rien.',
  '- Marque ces verdicts "web": true. Tu n’arrêtes pas le serveur : revo-flow le fait.',
  '',
  '## Preuve mobile',
  'Seulement si ta tâche l’ouvre (paragraphe « Preuve mobile » de la tâche : le projet est une app Flutter, React Native ou Expo) :',
  '- Demande l’app avec l’outil mcp__revo-flow__verif, action "mobile" : revo-flow choisit l’appareil (téléphone branché, sinon émulateur ou simulateur), demande à l’utilisateur, lance l’app et te dit quand elle est à l’écran, ou pourquoi non (alors le critère est non vérifiable).',
  '- Observe et agis avec l’outil mcp__revo-flow__mobile (capture, arbre, journal, toucher, glisser, texte, touche) ; lis chaque capture avec Read. L’utilisateur regarde l’appareil en direct : une action à la fois, et une capture avant de juger. N’entre aucun identifiant.',
  '- Faits exigés pour un « ok » ou un « ko » mobile : l’écran vu (texte de l’arbre ou de la capture), le nombre d’exceptions, de débordements et d’erreurs du journal, et « capture n ». Une capture seule ne prouve rien.',
  '- Marque ces verdicts "mobile": true. Tu n’arrêtes ni l’app ni l’émulateur : revo-flow le fait.',
  '',
  '## Architecture (étape ARCHI, toujours)',
  'À chaque flow, ta tâche porte aussi l’étape ARCHI : le code de la branche respecte-t-il l’architecture du projet ? Fichiers rangés là où le projet range leurs semblables, conventions de nommage et de couches suivies, et rien de redéfini qui existe déjà (types, interfaces, modèles, fonctions, composants, constantes).',
  '- Lis les documents d’architecture cités par ta tâche, puis les fichiers de la branche et leurs voisins (git ls-files, git ls-tree, git grep -n -w <Nom>).',
  '- Les indices de revo-flow sont des pistes, pas des verdicts : confirme ou écarte chacun en lisant le code.',
  '- « ok » : la preuve dit ce que tu as lu et comparé (« 4 fichiers lus ; RecapPage sous lib/features/recap/ comme les autres pages ; Panier importé de lib/models/panier.dart, pas redéfini »). « ko » : chaque problème avec le fichier, ce qui ne va pas, ce qui existe déjà (chemin:ligne) et où il faudrait le mettre. Une lecture de code suffit ici : pas de commande à lancer.',
  '',
  '## Réponse',
  'Quelques lignes au plus, puis un seul bloc json : un tableau, un objet par critère, dans l’ordre des critères, et toujours l’objet ARCHI à la fin.',
  '```json',
  '[{"id":"C1","verdict":"ok","preuve":"<commande> → <extrait de sortie>"},{"id":"ARCHI","verdict":"ok","preuve":"<fichiers lus et comparés>"}]',
  '```',
  'verdict vaut "ok", "ko" ou "non-verifiable" ; preuve : une ou deux phrases, 400 caractères au plus, avec la commande et l’extrait. "web": true ou "mobile": true, facultatifs, marquent un verdict appuyé sur la preuve web ou mobile. Un critère sans verdict compte comme non vérifiable ; un « ok » sans preuve aussi.',
].join('\n')

/** Le diff --stat donné au vérificateur : 60 lignes au plus. */
const STAT_MAX = 60

/**
 * La tâche donnée au vérificateur : les critères, les fichiers du flow (git diff --stat), les commandes confirmées
 * qu'il peut lancer (argv exact ; « {fichiers} » = un ou plusieurs chemins) et, facultatifs, les triches déjà repérées
 * et le paragraphe de la preuve à l'exécution (« Preuve web » de web.ts, verifierWebTask, ou « Preuve mobile » de mobile.ts,
 * verifierMobileTask, selon le projet), ajouté tel quel avant la consigne finale.
 */
export function verifierTask(
  criteres: Critere[],
  diffStat: string,
  commandes: VerifCommande[],
  triches: Triche[] = [],
  web?: string,
  archi?: string,
  worktree?: string,
): string {
  const stat = (typeof diffStat === 'string' ? diffStat : '').split(/\r?\n/).filter(l => l.trim() !== '')
  const statLignes = stat.length > STAT_MAX ? [...stat.slice(0, STAT_MAX), `… et ${stat.length - STAT_MAX} autres lignes (git diff --stat)`] : stat
  const cmds = (Array.isArray(commandes) ? commandes : []).filter(c => Array.isArray(c?.argv) && c.argv.length > 0)
  const aArchi = typeof archi === 'string' && archi.trim() !== ''
  const ids = [...criteres.map(c => c.id), ...(aArchi ? ['ARCHI'] : [])].join(', ')
  const wt = typeof worktree === 'string' && worktree.trim() !== '' ? worktree.trim() : undefined
  const exemple = cmds[0] ? commandeAffichee(cmds[0].argv).replace(/\s*\{fichiers\}/, '') : 'git diff --stat'
  return [
    '# Vérification du flow',
    '',
    ...(criteres.length
      ? ['Critères d’acceptation à juger :', ...criteres.map(c => `- ${c.id} : ${c.texte}`)]
      : ['Le plan n’a pas de critère d’acceptation : ta vérification porte sur l’architecture (étape ARCHI).']),
    '',
    ...(wt
      ? [
          `Le flow a écrit dans le worktree ${wt}, pas dans la racine de ta session. Lance chaque commande depuis ce dossier, sous cette forme :`,
          cdWorktree(wt, exemple),
          `C’est le seul enchaînement permis, vers ce dossier exactement. Sans ce cd, les commandes testent le code de la racine, pas celui du flow. Pour git : git -C "${wt}" diff.`,
          '',
        ]
      : []),
    'Fichiers du flow (git diff --stat) :',
    ...(statLignes.length ? statLignes : ['(aucun fichier modifié)']),
    '',
    ...(cmds.length
      ? [
          `Commandes confirmées, à lancer telles quelles depuis ${wt ? 'le worktree du flow (cd ci-dessus)' : 'la racine du projet'} (« {fichiers} » = un ou plusieurs chemins) :`,
          ...cmds.map(c => `- ${commandeAffichee(c.argv)} (${c.outil}, portée ${c.portee})`),
        ]
      : ['Aucune commande confirmée : seules les lectures sont permises ; un critère qui demande une exécution est non vérifiable.']),
    ...(triches.length
      ? ['', 'Triches repérées par revo-flow dans le diff (à confirmer et à citer dans la preuve) :', ...triches.map(t => `- ${t.motif} : ${t.fichier}${t.extrait ? ` (${t.extrait})` : ''}`)]
      : []),
    ...(typeof web === 'string' && web.trim() !== '' && criteres.length ? ['', web] : []),
    ...(aArchi ? ['', archi!] : []),
    '',
    `Rends le bloc json avec un verdict pour ${ids}.`,
  ].join('\n')
}

/** JSON.parse tolérant : retente sans les virgules finales ; undefined si illisible. */
function lireJson(s: string): unknown {
  for (const essai of [s, s.replace(/,\s*([\]}])/g, '$1')]) {
    try {
      return JSON.parse(essai)
    } catch {
      // essai suivant
    }
  }
  return undefined
}

/** Les verdicts bruts d'une valeur JSON : tableau, { verdicts: [...] }, ou { C1: {...} | "ok" }. */
function entreesDe(v: unknown): Record<string, unknown>[] | undefined {
  if (Array.isArray(v)) return v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  for (const k of ['verdicts', 'criteres', 'resultats', 'results']) if (Array.isArray(o[k])) return entreesDe(o[k])
  const parId = Object.entries(o).filter(([k]) => /^c?\s*\d+$/i.test(k.trim()))
  if (parId.length === 0) return undefined
  return parId.map(([id, x]) => (typeof x === 'object' && x !== null ? { id, ...(x as Record<string, unknown>) } : { id, verdict: x }))
}

const sansAccents = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '')
const VERDICT_OK = new Set(['ok', 'pass', 'passe', 'passed', 'vert', 'valide', 'true', '✓'])
const VERDICT_KO = new Set(['ko', 'fail', 'failed', 'echec', 'echoue', 'rouge', 'false', '✗'])
const PREUVE_MAX = 600

/** « c2 », « 2 », « C 2 » → « C2 ». */
const idDe = (x: unknown) => {
  const m = /^c?\s*(\d+)$/i.exec(String(x ?? '').trim())
  return m ? `C${Number(m[1])}` : String(x ?? '').trim().toUpperCase()
}

/**
 * Lit la réponse du vérificateur : le dernier bloc json lisible (```json ou ```), sinon le tableau ou l'objet du texte.
 * Un verdict par critère, dans l'ordre des critères : critère absent → non-verifiable ; « ok » sans preuve →
 * non-verifiable (une preuve s'exécute, §1) ; verdict inconnu → non-verifiable ; ids inconnus ignorés. « web: true »
 * et « mobile: true » sont gardés quand l'objet les porte (preuve web v3, preuve mobile v3.1), absents sinon.
 */
export function parseVerdicts(text: string, criteres: Critere[]): CritereVerdict[] {
  const t = typeof text === 'string' ? text : ''
  const candidats = [...t.matchAll(/```[a-zA-Z]*\s*\n?([\s\S]*?)```/g)].map(m => m[1]!).reverse()
  const crochet = t.indexOf('[')
  if (crochet >= 0 && t.lastIndexOf(']') > crochet) candidats.push(t.slice(crochet, t.lastIndexOf(']') + 1))
  const accolade = t.indexOf('{')
  if (accolade >= 0 && t.lastIndexOf('}') > accolade) candidats.push(t.slice(accolade, t.lastIndexOf('}') + 1))
  let entrees: Record<string, unknown>[] | undefined
  for (const c of candidats) {
    entrees = entreesDe(lireJson(c.trim()))
    if (entrees?.length) break
  }
  const parId = new Map<string, CritereVerdict>()
  for (const e of entrees ?? []) {
    const id = idDe(e.id ?? e.critere)
    const brut = sansAccents(String(e.verdict ?? e.statut ?? '').trim().toLowerCase())
    const preuve = String(e.preuve ?? e.proof ?? e.evidence ?? '').trim().slice(0, PREUVE_MAX)
    const verdict = VERDICT_OK.has(brut) ? 'ok' : VERDICT_KO.has(brut) ? 'ko' : 'non-verifiable'
    const web = { ...(e.web === true ? { web: true } : {}), ...(e.mobile === true ? { mobile: true } : {}) }
    parId.set(
      id,
      verdict === 'ok' && !preuve ? { id, verdict: 'non-verifiable', preuve: 'verdict « ok » sans preuve exécutée', ...web } : { id, verdict, preuve, ...web },
    )
  }
  const absent = entrees ? 'pas de verdict du vérificateur pour ce critère' : 'réponse du vérificateur illisible (pas de bloc json)'
  return criteres.map(c => parId.get(c.id) ?? { id: c.id, verdict: 'non-verifiable', preuve: absent })
}

// ── Testeur ──────────────────────────────────────────────────────────────

/**
 * La consigne ajoutée au brief d'un agent testeur (tâches de type test, §3). Tests écrits à partir des critères et des
 * interfaces, jamais calqués sur le code des implémenteurs (ExecCritic : les tests de l'agent lui-même nuisent).
 * Décision de l'utilisateur (2026-10-25) : les tests restent dans le dépôt après le flow.
 */
export const TESTER_BRIEF = [
  '# Ton rôle : testeur revo-flow',
  'Tu écris les tests qui diront si la feature est faite. Pars des critères d’acceptation du plan (C1, C2…) et des interfaces : signatures, types, schéma GraphQL, props, routes, spec. Ne pars pas du code que les implémenteurs écrivent : ne lis pas leurs fichiers pour calquer tes tests sur ce qu’ils font.',
  '- Au moins un test par critère, nommé d’après lui (ex. « C2 : arrondit le total au centime ») pour que le vérificateur s’y retrouve.',
  '- Tu n’écris que des fichiers de test (*.test.ts, *.spec.ts, *_test.dart, ou sous test/, tests/, __tests__/, integration_test/) : revo-flow refuse toute autre édition. Ne modifie jamais le code de production ; si une interface manque ou est ambiguë, dis-le dans ta réponse au lieu de la créer.',
  '- Suis les conventions de test du projet (framework, dossiers, aides existantes). Un test qui demande un serveur, une base ou un émulateur : signale-le dans ta réponse.',
  '- Des assertions précises sur le résultat attendu. Pas de .skip, .only, test.todo, ni de test qui passe quoi qu’il arrive.',
  '- Tes tests peuvent échouer tant que la feature n’est pas finie : c’est attendu, ne les affaiblis pas pour qu’ils passent.',
  '- À ta fin, revo-flow gèle tes fichiers de test : plus personne ne les modifie sans l’accord de l’utilisateur. Ils restent dans le dépôt après le flow.',
  '- Termine en listant tes fichiers de test et, pour chaque critère, le ou les tests qui le couvrent.',
].join('\n')
