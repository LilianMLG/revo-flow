// /revo-flow doctor et /revo-flow version (docs/rd-v3/README.md §2.2) : ce que le mod a détecté sur le projet courant et ce qu'il y fera.
// Module PUR : aucun accès à `$`, tout entre en paramètres (la collecte, en lecture seule, est dans register.tsx). Rien ne lève.
// Du texte aligné comme la maquette, pas de Markdown.
import type { AgentDef } from '../types/agents'
import type { CacheStats } from '../types/cache'
import type { CoffreDoctor, CoffreOptions } from '../types/coffre'
import type { ProjetVerif, VerifCommande, VerifMode, VerifOutil } from '../types/verif'
import { CLAUDE_CONSEILLE, conseilClaude } from './version-claude'
import { CRAP_SEUIL } from './verif/crap'
import { commandLabel } from './verif/detect'
import { baseFor } from './verif/base'
import { durationOf } from './verif/runner'
import { MOBILE_MCP_PAQUET, deviceLabel, frameworkLabel, type MobileDispo } from './verif/mobile'
import { DEVTOOLS_MCP_PAQUET, commandeText, type WebDispo } from './verif/web'
import type { StopSaute } from './verif/porte-base'

/** Largeur de la colonne des titres (« Stack », « Typage »…) : la maquette aligne le reste dessous. */
const TITRE = 13
/** Au plus tant de manifestes cités après la stack. */
const MANIFESTES_MAX = 5

/** Les options du coffre et, si collecté, l'état de chaque coffre : notes de l'index en mémoire, pas encore indexé, ou illisible. */
export type DoctorCoffre = CoffreOptions & { etats?: CoffreDoctor[] }

/** Les entrées de doctorText : tout ce que la commande a collecté, sans rien lancer de ce que la porte lance. */
export type DoctorInput = {
  /** Le nom du projet ; absent = aucun projet git reconnu ici. */
  nom?: string
  /** graph.projet.stack (« Nuxt 3, Pinia, vitest » ; « inconnue » ou absent si le projet n'a pas de graphe). */
  stack?: string
  /** Les manifestes et fichiers de configuration présents (manifestsOf). */
  manifestes: string[]
  /** Les commandes de la porte : celles confirmées du projet, sinon celles que detectCommands trouve maintenant. */
  commandes: VerifCommande[]
  /** confirmee : commandes déjà confirmées, manifestes inchangés ; a-confirmer : détectées, la question viendra au premier flow. */
  confirmation: 'confirmee' | 'a-confirmer'
  /** projet.verif du graphe : durées apprises (durationOf) et bases de référence (baseFor). */
  verif?: ProjetVerif
  /** Le commit courant (HEAD), pour retrouver sa base de référence. */
  commit?: string
  /** Les options du mod. */
  mode: VerifMode
  crap: boolean
  cache: boolean
  agentsActif: boolean
  /** Les options du coffre Obsidian (v3.9) et l'état de chaque coffre (coffreDoctor) ; absent ou sans chemin = « désactivé ». */
  coffre?: DoctorCoffre
  /** computeStats du graphe ; null = pas de graphe. */
  stats: CacheStats | null
  /** Flows au journal du graphe (graph.journal). */
  journal: number
  /** Les agents installés (catalogue) ; vide si l'option est coupée. */
  agents: AgentDef[]
  /** Les pièges d'environnement, déjà complets (detectCommands, flutterVersionTrap). */
  pieges: string[]
  /** La preuve web : option, serveur de dev détecté, REVO_WEB_LOGIN défini ; absent = rubrique non affichée. */
  web?: WebDispo
  /** La preuve mobile : option, app détectée, appareils vus ; absent = rubrique non affichée. */
  mobile?: MobileDispo
  /** La livraison (v3.4) : la ligne déjà écrite (doctorLivraison) ; absent = rubrique non affichée. */
  livraison?: string
  /** Code Mode de Claude Code (expérimental) actif dans cette session ; absent = rubrique non affichée. */
  codeMode?: boolean
  /** La version de Claude Code de la session (v3.18) ; absent = rubrique non affichée. */
  claude?: string
  /** Les erreurs avalées par les `.catch` de revo-flow pendant la session, déjà écrites (erreursDoctor) ; absent ou vide = rien d'affiché. */
  erreurs?: string[]
  /** Le nombre total d'erreurs du journal, quand il dépasse les lignes montrées : « 10 sur 30 ». */
  erreursTotal?: number
  /** Le hook classic.Stop de revo-flow sauté par un autre plugin (v3.10, store) ; absent = rubrique Porte de fin non affichée. */
  stopSaute?: StopSaute
}

/** La variable d'environnement qui active Code Mode dans Claude Code (v2.1.323 et suivantes). */
export const CODE_MODE_ENV = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'

/** La valeur de la variable active-t-elle Code Mode ? « 1 », « true », « yes » ou « on », les valeurs vraies des variables de Claude Code. */
export const isCodeMode = (valeur: string | undefined) => /^(1|true|yes|on)$/i.test((valeur ?? '').trim())

const LIBELLE: Record<VerifOutil, string> = { generation: 'Génération', format: 'Format', lint: 'Lint', typage: 'Typage', tests: 'Tests', qualite: 'CRAP' }

/** Une durée courte : « < 1 s », « 40 s », « 2 min 05 s ». */
function duree(ms: number): string {
  if (ms < 1000) return '< 1 s'
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`
const ligne = (titre: string, texte: string) => `${titre.padEnd(TITRE)}${texte}`.trimEnd()
/** Les lignes suivantes d'une rubrique, alignées sous la première. */
const suite = (texte: string) => `${' '.repeat(TITRE)}${texte}`

/**
 * Les manifestes et fichiers de configuration à citer : package.json, pubspec.yaml, puis les configurations de la racine
 * (nuxt.config.ts, vitest.config.ts, eslint.config.mjs…), puis les CI et autres manifestes lus. `read` : chemin → texte (undefined = absent).
 */
export function manifestsOf(files: string[], read: Record<string, string | undefined>): string[] {
  const presents = Object.keys(read).filter(p => read[p] !== undefined)
  const racine = files.filter(f => /^(nuxt|vite|vitest|jest|eslint|playwright|tailwind)\.config\.[cm]?[jt]s$/.test(f) || /^\.eslintrc(\.(c?js|json|ya?ml))?$/.test(f)).sort()
  const tete = ['package.json', 'pubspec.yaml'].filter(p => presents.includes(p))
  const tous = [...new Set([...tete, ...racine, ...presents.filter(p => !tete.includes(p)).sort()])]
  return tous.length > MANIFESTES_MAX ? [...tous.slice(0, MANIFESTES_MAX), '…'] : tous
}

/** « Nuxt 3, Pinia, vitest » devient « Nuxt 3 + Pinia + vitest ». */
const stackText = (stack: string) => stack.split(',').map(s => s.trim()).filter(Boolean).join(' + ')

/** La commande telle qu'un humain la tape : sans les formats machine, sans les options de couverture ; {fichiers} reste lisible. */
function shortArgv(argv: string[]): string {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]!
    if (t === '-f' && argv[i + 1] === 'json') i++
    else if (/^--(run|passWithNoTests|json|machine|reporter=.*|format=machine|coverage.*|coverageReporters=.*|coverageDirectory=.*|coverage-path=.*)$/.test(t)) continue
    else out.push(/\s/.test(t) ? `"${t}"` : t)
  }
  return out.join(' ')
}

/** D'où vient la commande : « CI .gitlab-ci.yml », « script lint », « déduit (biome.json) ». */
function sourceText(c: VerifCommande): string {
  if (c.source === 'ci') return `CI${c.origine ? ` ${c.origine}` : ''}`
  if (c.source === 'script') return c.origine || 'script'
  if (c.source === 'orchestrateur') return 'orchestrateur'
  return `déduit${c.origine ? ` (${c.origine})` : ''}`
}

/** Les lignes Lint, Typage, Tests… : la commande, puis d'où elle vient, sa portée, sa durée connue. */
function commandLines(commandes: VerifCommande[], verif: ProjetVerif | undefined): string[] {
  const lancees = commandes.filter(c => c.format !== 'crap')
  const largeur = Math.max(0, ...lancees.map(c => (shortArgv(c.argv) || commandLabel(c)).length))
  const vus = new Set<VerifOutil>()
  return lancees.map(c => {
    const ms = durationOf(verif, c.id)
    const parts = [
      sourceText(c),
      ...(c.portee === 'projet' ? ['projet entier'] : []),
      ...(c.portee === 'lies' ? ['tests liés aux fichiers du flow'] : []),
      ...(ms ? [`≈ ${duree(ms)} en moyenne`] : []),
      ...(c.outil === 'tests' ? [c.argv.some(t => t.startsWith('--coverage')) ? 'couverture mesurée' : 'sans couverture'] : []),
      ...(c.declencheur ? [`si un fichier ${c.declencheur.replace(/^\*\*\//, '')} change`] : []),
      ...(c.exclus?.length ? [`exclus : ${c.exclus.join(', ')}`] : []),
    ]
    const titre = vus.has(c.outil) ? '' : LIBELLE[c.outil]
    vus.add(c.outil)
    return ligne(titre, `${(shortArgv(c.argv) || commandLabel(c)).padEnd(largeur)}  ${parts.join(' · ')}`)
  })
}

/** La rubrique CRAP : actif avec son seuil, ou pourquoi il ne mesure rien. */
function crapLine(input: DoctorInput): string {
  const c = input.commandes.find(x => x.format === 'crap')
  if (!input.crap) return ligne('CRAP', 'désactivé (option crap)')
  if (c) return ligne('CRAP', `actif (seuil ${c.seuil ?? CRAP_SEUIL})`)
  const testeur = input.commandes.some(x => x.outil === 'tests')
  return ligne('CRAP', testeur ? 'option active, mais les tests liés ne mesurent pas leur couverture : aucun score' : 'option active, mais aucun test lié à lancer : aucun score')
}

/** La rubrique Porte : le mode, et si les commandes sont déjà confirmées. */
function gateLine(input: DoctorInput, nb: number): string {
  if (input.mode === 'off') return ligne('Porte', 'désactivée (option verif) : aucune vérification ne sera lancée')
  if (nb === 0)
    return ligne('Porte', 'ne fera rien : aucune vérification reconnue (ni CI, ni script lint / typecheck / test, ni outil connu) ; un flow se terminera « non vérifié »')
  const mode = input.mode === 'observer' ? 'observer (affiche, ne bloque jamais)' : 'bloquer (refuse de conclure tant qu\'une erreur nouvelle subsiste)'
  const conf = input.confirmation === 'confirmee' ? 'commandes confirmées' : 'commandes à confirmer au premier flow'
  return ligne('Porte', `${mode} · ${conf}`)
}

/** « 2026-11-29 14:05 » d'une date ISO ; le texte tel quel s'il n'en a pas la forme. */
const dateCourte = (le: string) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(le) ? `${le.slice(0, 10)} ${le.slice(11, 16)}` : le)

/** Le hook Stop jamais sauté, ou combien de fois et quand pour la dernière. */
const stopSauteText = (s: StopSaute): string =>
  s.fois > 0
    ? `hook Stop déjà sauté par un autre plugin : ${s.fois} fois${s.derniere ? `, dernière le ${dateCourte(s.derniere)}` : ''}`
    : 'hook Stop jamais sauté par un autre plugin'

/**
 * La rubrique Porte de fin (v3.10) : un plugin géré peut sauter le hook Stop de revo-flow ; le repli juge alors la porte à la fin du tour
 * et relance l'orchestrateur. Rien sans l'entrée ni avec la porte coupée ; en observateur, il n'y a rien à bloquer.
 */
function porteFinLines({ mode, stopSaute }: Pick<DoctorInput, 'mode' | 'stopSaute'>): string[] {
  if (!stopSaute || mode === 'off') return []
  const repli = mode === 'observer' ? 'observateur : rien à bloquer' : 'repli actif : la porte est jugée à la fin du tour, l’orchestrateur relancé si elle refuse'
  return [ligne('Porte de fin', `${stopSauteText(stopSaute)} · ${repli}`)]
}

/** La rubrique Base : erreurs préexistantes par commande au commit courant. */
function baseLine(input: DoctorInput): string {
  const commit = input.commit?.trim() ?? ''
  const court = commit.slice(0, 7)
  if (!commit) return ligne('Base', 'pas de commit : aucune base de référence')
  const base = baseFor(input.verif, commit)
  if (!base) return ligne('Base', `commit ${court}, pas encore de base : elle se prend pendant la planification du prochain flow`)
  const nom = (id: string) => input.commandes.find(c => c.id === id)?.outil ?? id
  const parts = base.commandes.map((id, i) => {
    const n = base.signatures.filter(s => s.slice(0, s.indexOf('|')) === id).length
    return i === 0 ? `${n} ${n > 1 ? 'erreurs préexistantes' : 'erreur préexistante'} (${LIBELLE[nom(id) as VerifOutil]?.toLowerCase() ?? id})` : `${n} (${LIBELLE[nom(id) as VerifOutil]?.toLowerCase() ?? id})`
  })
  return ligne('Base', `commit ${court}${parts.length ? `, ${parts.join(', ')}` : ''}`)
}

/** La rubrique Cache : taille du graphe, fiches, journal. */
function cacheLine(input: DoctorInput): string {
  const s = input.stats
  const fin = input.cache ? '' : ' · option cache désactivée : rien n\'est injecté aux agents'
  if (!s) return ligne('Cache', `pas encore de graphe : il se construit au premier flow ou avec /revo-flow cache${fin}`)
  return ligne('Cache', `graphe de ${plural(s.fichiers, 'fichier')}, ${plural(s.features, 'fiche')}, ${plural(input.journal, 'flow')} au journal${fin}`)
}

/** Le nom du dossier d'un chemin de coffre (« ~/Obsidian/Cerveau » → « Cerveau »), sans lire le disque. */
const nomCoffre = (chemin: string): string => chemin.split(/[\\/]/).filter(Boolean).pop() ?? chemin

/**
 * La rubrique Coffre (v3.9) : désactivé sans chemin ; avec l'état des coffres, une ligne par coffre (notes, pas encore indexé ou
 * illisible et pourquoi) puis les dossiers exclus et le dossier d'écriture ; sans, les noms et le mode d'écriture. Aucune lecture disque.
 */
export function coffreLines(c: DoctorCoffre | undefined): string[] {
  if (!c?.chemins.length) return [ligne('Coffre', 'désactivé')]
  if (!c.etats?.length) return [ligne('Coffre', coffreDetail(c))]
  const [premier, ...autres] = c.etats.map(etatCoffre)
  return [ligne('Coffre', premier!), ...autres.map(suite), suite(reglagesCoffre(c))]
}

/** Les notes de l'index en mémoire (partiel s'il a été coupé), ou pas encore indexé : doctor ne parcourt pas le coffre. */
const notesCoffre = (e: CoffreDoctor): string =>
  e.notes === undefined ? 'pas encore indexé (il le sera au prochain /revo-flow)' : `${plural(e.notes, 'note')}${e.tronque ? ', index partiel' : ''}`

/** « Cerveau : 412 notes », ou « Veille : illisible (pourquoi) ». */
const etatCoffre = (e: CoffreDoctor): string => `${e.nom} : ${e.raison ? `illisible (${e.raison})` : notesCoffre(e)}`

/** Les dossiers exclus, puis le dossier des notes de flow dans le premier coffre, ou lecture seule. */
function reglagesCoffre(c: CoffreOptions): string {
  const exclus = c.exclus.length ? `exclus : ${c.exclus.join(', ')}` : 'aucun dossier exclu'
  return `${exclus} · ${c.ecriture ? `écriture dans ${nomCoffre(c.chemins[0]!)}/${c.dossier}` : 'lecture seule'}`
}

/** Les coffres par leur nom de dossier, puis écriture dans le dossier des notes de flow ou lecture seule. */
function coffreDetail(c: CoffreOptions): string {
  const fin = c.ecriture ? `écriture dans ${c.dossier}` : 'lecture seule'
  return `${c.chemins.map(nomCoffre).join(', ')} · ${fin}`
}

/** La rubrique Agents : combien, d'où, et s'ils sont proposés au plan. */
function agentsLine(input: DoctorInput): string {
  if (!input.agentsActif) return ligne('Agents', 'option agents désactivée : rien n\'est lu ni proposé, general-purpose comme avant')
  if (input.agents.length === 0) return ligne('Agents', 'aucun agent installé : general-purpose et Explore seulement')
  const parSource = new Map<string, number>()
  for (const d of input.agents) {
    const k = d.source === 'plugin' ? (d.plugin ?? 'plugin') : d.source === 'projet' ? 'projet' : 'personnels'
    parSource.set(k, (parSource.get(k) ?? 0) + 1)
  }
  const detail = [...parSource.entries()].map(([k, n]) => `${k} ×${n}`).join(', ')
  return ligne('Agents', `${input.agents.length} installés (${detail}), proposés au plan`)
}

/** La rubrique Web : la commande du serveur de dev et son port, les outils du vérificateur, la connexion de test. */
function webLines(w: WebDispo): string[] {
  if (w.option === 'off') return [ligne('Web', 'preuve web désactivée (option web)')]
  const s = w.serveur
  if (!s) return [ligne('Web', 'aucun serveur de dev détecté (pas de script dev) : pas de preuve web')]
  const outils = w.option === 'devtools' ? `extension Claude in Chrome, ou Chrome DevTools MCP (npx ${DEVTOOLS_MCP_PAQUET})` : 'extension Claude in Chrome'
  const port = s.port ? `port ${s.port}` : 'port inconnu (lu dans la sortie)'
  const login = w.login
    ? 'REVO_WEB_LOGIN défini : le serveur de dev connaît le compte de test (revo-flow ne le lit jamais)'
    : 'REVO_WEB_LOGIN absent : si l’app demande une connexion, définissez-la pour le serveur de dev ; revo-flow ne la lit jamais'
  return [ligne('Web', `${commandeText(s)} · ${port} · ${s.origine} · preuve web au vérificateur sur votre accord · outils : ${outils}`), suite(login)]
}

/** Les outils du vérificateur sur l'appareil, selon l'option mobile. */
const outilsMobile = (option: MobileDispo['option']) =>
  option === 'mcp' ? `outil mobile de revo-flow (capture, arbre, journal, gestes), et mobile-mcp (npx ${MOBILE_MCP_PAQUET})` : 'outil mobile de revo-flow (capture, arbre, journal, gestes)'

/** Les appareils du poste, ou ce qu'il faut faire quand il n'y en a pas. */
const appareilsMobile = (m: MobileDispo) =>
  m.appareils?.length ? `appareils : ${m.appareils.map(deviceLabel).join(', ')}` : 'aucun appareil vu : branchez un téléphone (adb ou Xcode) ou créez un émulateur / simulateur'

/**
 * La rubrique Mobile : l'app détectée, les appareils du poste (téléphone branché, émulateur, simulateur), la commande de lancement retenue
 * (v3.15) et ce que fera le vérificateur.
 */
function mobileLines(m: MobileDispo): string[] {
  if (m.option === 'off') return [ligne('Mobile', 'preuve mobile désactivée (option mobile)')]
  const app = m.app
  if (!app) return [ligne('Mobile', 'aucune app mobile détectée (ni pubspec.yaml Flutter, ni react-native ou expo) : pas de preuve mobile')]
  return [
    ligne('Mobile', `app ${frameworkLabel(app.framework)} (${app.origine}, ${app.plateformes.join(' et ')}) · preuve mobile au vérificateur sur votre accord, en direct sur l’appareil · outils : ${outilsMobile(m.option)}`),
    suite(appareilsMobile(m)),
    ...(m.lancement ? [suite(`lancement : ${m.lancement}`)] : []),
  ]
}

/** La rubrique Claude Code (v3.18) : la version de la session, et le conseil si elle est trop ancienne. */
const claudeLines = (version: string | undefined): string[] =>
  version ? [ligne('Claude Code', conseilClaude(version) ?? `${version} (conseillée : ${CLAUDE_CONSEILLE} ou plus)`)] : []

/**
 * La rubrique Code Mode : en Code Mode le modèle n'a qu'un outil, REPL, et tous ses appels (shell, fichiers, MCP) partent d'un script.
 * Essayé sur Claude Code 2.1.332 : les appels du script passent par les hooks du mod sous le nom habituel de l'outil (la garde anti-merge
 * refuse un push sur main par tools.Bash, Bash et $`…`), un outil retiré à un agent n'existe pas dans son script, et un flow complet tourne.
 */
function codeModeLines(input: Pick<DoctorInput, 'codeMode' | 'web' | 'mobile'>): string[] {
  if (input.codeMode === undefined) return []
  if (!input.codeMode) return [ligne('Code Mode', `inactif (${CODE_MODE_ENV} absent ou à 0)`)]
  return [
    // Seul ce qui a été essayé est affirmé : la garde anti-merge. Le gel des tests et le vérificateur passent par le même hook, sans essai.
    ligne('Code Mode', 'actif (expérimental) : la garde anti-merge voit les appels faits depuis un script (essayé) ; gel des tests et lecture seule du vérificateur non essayés dans ce mode'),
    ...webProofNote(input),
    suite(`reprise : claude --resume et --continue exigent la même variable (${CODE_MODE_ENV}=1)`),
  ]
}

/** Le rappel sur la preuve web en Code Mode : seulement pour un projet qui en a une (serveur de dev détecté, option active, pas d'app mobile). */
function webProofNote({ web, mobile }: Pick<DoctorInput, 'web' | 'mobile'>): string[] {
  if (!web?.serveur || web.option === 'off' || mobile?.app) return []
  const repli = web.option === 'devtools' ? 'le repli Chrome DevTools MCP reste' : 'option web « devtools » pour le repli Chrome DevTools MCP'
  return [suite(`preuve web : l’extension Claude in Chrome n’est pas disponible en Code Mode (documentation de Claude Code) ; ${repli}`)]
}

/** La rubrique des erreurs récentes, après les pièges : un titre avec leur nombre, une ligne chacune ; rien s'il n'y en a pas. */
function erreursLines(erreurs: string[] | undefined, total = 0): string[] {
  if (!erreurs?.length) return []
  const compte = total > erreurs.length ? `${erreurs.length} sur ${total}` : `${erreurs.length}`
  return ['', `Erreurs récentes (${compte})`, ...erreurs.map(e => `  ${e}`)]
}

/**
 * Le texte de /revo-flow doctor. Sans projet : le dit, et dit que la porte ne fera rien. Avec un projet : stack, porte, une ligne par
 * commande, CRAP, base de référence, cache, agents, pièges.
 */
export function doctorText(input: DoctorInput): string {
  if (!input.nom) {
    return [
      'revo-flow doctor',
      'Aucun projet git reconnu ici.',
      '',
      'La porte de vérification ne fera rien : sans projet, revo-flow n\'a ni commande à détecter, ni base de référence, ni cache ; un flow se terminera « non vérifié ».',
      'Ouvrez Claude Code dans un dépôt git, puis relancez /revo-flow doctor.',
      // Code Mode tient à la session, pas au projet : il se dit ici aussi (sans projet, ni preuve web ni mobile à rappeler).
      ...claudeLines(input.claude),
      ...codeModeLines({ codeMode: input.codeMode }),
      ...erreursLines(input.erreurs, input.erreursTotal),
    ].join('\n')
  }
  const lignes = [`revo-flow doctor · ${input.nom}`]
  const stack = input.stack && input.stack !== 'inconnue' ? stackText(input.stack) : 'non reconnue'
  lignes.push(ligne('Stack', `${stack}${input.manifestes.length ? ` (${input.manifestes.join(', ')})` : ''}`))
  lignes.push(gateLine(input, input.commandes.filter(c => c.format !== 'crap').length))
  lignes.push(...porteFinLines(input))
  lignes.push(...commandLines(input.commandes, input.verif))
  lignes.push(crapLine(input))
  lignes.push(baseLine(input))
  lignes.push(cacheLine(input))
  lignes.push(agentsLine(input))
  lignes.push(...coffreLines(input.coffre))
  // Un projet a l'une ou l'autre : la rubrique Mobile remplace la rubrique Web quand une app mobile est détectée.
  if (input.mobile?.app || (input.mobile && !input.web)) lignes.push(...mobileLines(input.mobile))
  else if (input.web) lignes.push(...webLines(input.web))
  if (input.livraison) lignes.push(ligne('Livraison', input.livraison))
  lignes.push(...claudeLines(input.claude))
  lignes.push(...codeModeLines(input))
  if (input.pieges.length === 0) lignes.push(ligne('Pièges', 'aucun'))
  else input.pieges.forEach((p, i) => lignes.push(i === 0 ? ligne('Pièges', p) : suite(p)))
  lignes.push(...erreursLines(input.erreurs, input.erreursTotal))
  return lignes.join('\n')
}

/** La version lue dans le texte de .claude-plugin/plugin.json ; undefined si le texte manque ou est illisible. */
export function pluginVersion(text: string | undefined): string | undefined {
  try {
    const v = (JSON.parse(text ?? 'null') as { version?: unknown } | null)?.version
    return typeof v === 'string' && v ? v : undefined
  } catch {
    return undefined
  }
}

/** Le texte de /revo-flow version. */
export const versionText = (version: string | undefined): string => (version ? `revo-flow ${version}` : 'revo-flow : version illisible (.claude-plugin/plugin.json introuvable ou invalide)')
