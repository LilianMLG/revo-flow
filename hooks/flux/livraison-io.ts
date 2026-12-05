// La livraison (v3.4) côté moteur : forge du dépôt, branche par défaut, commit, push et PR ou MR d'un flow vérifié, et la ligne
// Livraison de doctor. Les décisions pures sont dans livraison.ts ; ici, les commandes. Pas de `$` : register.tsx passe un
// LivraisonCx (fluxCx).
import type { EngineInterface } from 'claude-code'

import type { Entry, Flow } from '../../types'
import type { VerifJournal } from '../../types/verif'
import {
  CORPS_MAX,
  CORPS_MAX_GLAB,
  LIVRER_BROUILLON,
  LIVRER_NON,
  argsMrCreate,
  argsMrList,
  argsPrCreate,
  brancheDeLivraison,
  cibleDistante,
  conseilCli,
  corpsDePr,
  defautDeGlab,
  doctorLivraison,
  etatCli,
  fichiersDeLivraison,
  finLivraison,
  forgeDe,
  hoteDuRemote,
  hotesGh,
  ligneRapport,
  messageCommit,
  poidsArgument,
  projetDuRemote,
  questionLivraison,
  questionPorte,
  repoPour,
  urlDansListeMr,
  urlDeMr,
  urlDePr,
  type Demande,
  type EtatCli,
  type Forge,
} from '../livraison'
import { brancheParDefaut } from '../merge'
import { relTo } from '../util'
import type { Avale } from '../erreurs'
import { normalizePath, parseStatus } from '../cache/store'
import { departDe, racineDe, type Comment, type Gate } from '../verif/porte-base'

type $ = EngineInterface

/** Ce que la livraison demande au moteur et à l'état de register.tsx ; les méthodes ne lèvent que comme $. */
export type LivraisonCx = {
  run: $['process']['run']
  fs: { read(path: string): Promise<string>; write(path: string, text: string): Promise<void>; exists(path: string): Promise<boolean> }
  askHow(question: string, options: string[], fallback: { headless: string; dismissed: string }): Promise<{ answer: string; how: Comment }>
  toast: $['ui']['toast']
  notify(text: string): Promise<void>
  entrees(): Promise<Entry[]>
  setFlow(change: (f: Flow) => Flow): Promise<unknown>
  isWindows(): Promise<boolean>
  /** Garde la trace d'une erreur avalée par un `.catch` (doctor la montre) ; rend undefined, ou le repli. */
  avale: Avale
  opts: { livraison: boolean }
}

/**
 * Une commande dans la racine du projet, sans jamais lever : réussie ou non, et sa sortie (stdout, puis stderr s'il y en a).
 * Jamais rognée : l'espace de tête d'une ligne de git status --porcelain fait partie du format.
 */
type Sortie = { ok: boolean; sortie: string; stdout: string; lance: boolean; code?: number }
async function commande(cx: LivraisonCx, racine: string, argv: string[], timeoutMs = 60_000): Promise<Sortie> {
  try {
    const r = await cx.run(argv, { cwd: racine, timeoutMs })
    return { ok: r.exitCode === 0, sortie: r.stderr ? `${r.stdout}\n${r.stderr}` : r.stdout, stdout: r.exitCode === 0 ? r.stdout : '', lance: true, code: r.exitCode ?? undefined }
  } catch (err) {
    // Le programme n'a pas pu être lancé (introuvable) : c'est ce qui distingue « absent » d'une erreur de connexion.
    return { ok: false, sortie: err instanceof Error ? err.message : String(err), stdout: '', lance: false }
  }
}

/** Les commandes propres à une forge : connexion, branche par défaut, demande ouverte de la branche, création. */
type OpsForge = {
  nom: Demande
  forge: string
  cli: 'gh' | 'glab'
  /** `repo` : le projet d'origin (--repo), pour que gh et glab ne prennent pas `upstream`. */
  defaut: (repo?: string) => string[]
  lireDefaut: (stdout: string) => string | undefined
  ouverte: (cible: string, repo?: string) => string[]
  lireOuverte: (stdout: string) => string | undefined
  /** La création : la description vient d'un fichier (gh) ou passe en texte (glab). */
  creer: (o: { base: string; branche: string; titre: string; fichier: string; texte: string; brouillon: boolean; repo?: string }) => string[]
  lireUrl: (stdout: string) => string | undefined
  corpsMax: number
  /** gh lit la description dans un fichier ; glab la reçoit en argument, mesurée une fois échappée. */
  corpsFichier: boolean
}

const nomDeBranche = (stdout: string) => {
  const n = stdout.trim()
  return n && !/\s/.test(n) ? n : undefined
}

const OPS: Record<'github' | 'gitlab', OpsForge> = {
  github: {
    nom: 'PR',
    forge: 'GitHub',
    cli: 'gh',
    defaut: repo => ['gh', 'repo', 'view', ...(repo ? [repo] : []), '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'],
    lireDefaut: nomDeBranche,
    ouverte: (cible, repo) => ['gh', 'pr', 'list', ...(repo ? ['--repo', repo] : []), '--head', cible, '--state', 'open', '--json', 'url', '--jq', '.[0].url'],
    lireOuverte: urlDePr,
    creer: o => argsPrCreate({ base: o.base, branche: o.branche, titre: o.titre, corps: o.fichier, brouillon: o.brouillon, ...(o.repo ? { repo: o.repo } : {}) }),
    lireUrl: urlDePr,
    corpsMax: CORPS_MAX,
    corpsFichier: true,
  },
  // GitLab auto-hébergé compris : --repo (URL web d'origin) fixe le projet et son hôte.
  gitlab: {
    nom: 'MR',
    forge: 'GitLab',
    cli: 'glab',
    defaut: repo => ['glab', 'repo', 'view', ...(repo ? [repo] : []), '--output', 'json'],
    lireDefaut: defautDeGlab,
    ouverte: (cible, repo) => argsMrList(cible, repo),
    lireOuverte: urlDansListeMr,
    creer: o => argsMrCreate({ base: o.base, branche: o.branche, titre: o.titre, description: o.texte, brouillon: o.brouillon, ...(o.repo ? { repo: o.repo } : {}) }),
    lireUrl: urlDeMr,
    corpsMax: CORPS_MAX_GLAB,
    corpsFichier: false,
  },
}

type Depot = { forge: Forge; gh: EtatCli; glab: EtatCli; detail: { gh: string; glab: string }; projet?: { hote: string; chemin: string } }

/**
 * La forge du dépôt : l'hôte du remote origin (sortie d'un git réussi seulement), reconnu par gh, glab ou son nom (un
 * .gitlab-ci.yml aussi si `ciGitlab` : doctor seulement, la livraison ne parie pas dessus) ; l'état de gh et de glab sur cet
 * hôte, leur sortie d'erreur, et le projet d'origin pour --repo. glab n'est pas interrogé pour github.com.
 */
async function forgeDuDepot(cx: LivraisonCx, racine: string, ciGitlab = false): Promise<Depot> {
  const url = (await commande(cx, racine, ['git', 'remote', 'get-url', 'origin'], 10_000)).stdout
  const hote = hoteDuRemote(url)
  if (!hote) return { forge: { forge: 'autre' }, gh: 'absent', glab: 'absent', detail: { gh: '', glab: '' } }
  const gh = await commande(cx, racine, ['gh', 'auth', 'status', '--hostname', hote], 15_000)
  const glab: Sortie = hote === 'github.com' ? { ok: false, sortie: '', stdout: '', lance: false } : await commande(cx, racine, ['glab', 'auth', 'status', '--hostname', hote], 15_000)
  const gitlabCi = ciGitlab && (await cx.fs.exists(`${normalizePath(racine)}/.gitlab-ci.yml`).catch(() => false))
  const forge = forgeDe(hote, { ghHotes: hotesGh(gh.sortie), glabHotes: hotesGh(glab.sortie), gitlabCi })
  const projet = projetDuRemote(url)
  return { forge, gh: etatCli(gh), glab: etatCli(glab), detail: { gh: gh.sortie, glab: glab.sortie }, ...(projet ? { projet } : {}) }
}

/**
 * La branche par défaut du dépôt : origin/HEAD si git le connaît (posé par git clone), sinon celle que la forge donne (gh repo
 * view, glab repo view) ; undefined si aucun ne répond : la livraison ne devine pas.
 */
async function brancheDefautDe(cx: LivraisonCx, racine: string, ops: OpsForge, repo?: string): Promise<string | undefined> {
  const local = await commande(cx, racine, ['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], 10_000)
  const lu = brancheParDefaut(local.stdout)
  if (lu) return lu
  return ops.lireDefaut((await commande(cx, racine, ops.defaut(repo), 30_000)).stdout)
}

/** La forge connectée du dépôt, avec ses commandes ; undefined (après un toast si gh ou glab n'est pas connecté) sinon. */
async function forgeConnectee(cx: LivraisonCx, racine: string): Promise<{ ops: OpsForge; repo?: string } | undefined> {
  const depot = await forgeDuDepot(cx, racine)
  const forge = depot.forge
  if (forge.forge === 'autre') return undefined
  const ops = OPS[forge.forge]
  if (depot[ops.cli] !== 'connecte') {
    cx.toast(`revo-flow : pas de ${ops.nom} proposée : ${conseilCli(ops.cli, depot[ops.cli], forge.hote, depot.detail[ops.cli])}.`)
    return undefined
  }
  const repo = depot.projet ? repoPour(ops.cli, depot.projet) : undefined
  return { ops, ...(repo ? { repo } : {}) }
}

/** La description de la PR ou de la MR : le rapport, coupé s'il dépasse ce que la forge accepte ; undefined si son fichier n'a pas pu être écrit. */
async function corpsDeLivraison(cx: LivraisonCx, ops: OpsForge, rapport: string) {
  const lu = await cx.fs.read(rapport).catch(() => '')
  const texteRapport = typeof lu === 'string' ? lu : ''
  const corps = corpsDePr(texteRapport, rapport, ops.corpsMax, ops.forge, ops.corpsFichier ? undefined : poidsArgument)
  const fichierCorps = corps.coupe && ops.corpsFichier ? rapport.replace(/\.md$/, '.pr.md') : rapport
  if (corps.coupe && ops.corpsFichier && !(await cx.fs.write(fichierCorps, corps.texte).then(() => true, () => false))) {
    cx.toast(`revo-flow : impossible d'écrire ${fichierCorps} (description coupée) : pas de ${ops.nom} proposée.`)
    return undefined
  }
  return { texteRapport, corps, fichierCorps }
}

/** La livraison peut-elle être proposée pour ce flow ? Vérifié, porte aveugle comprise (v3.14) ; rien à pousser sans fichier modifié. */
const livrable = (cx: LivraisonCx, flow: Flow, verif: VerifJournal | undefined, g: Gate | undefined, rapport: string | undefined): g is Gate =>
  cx.opts.livraison && !!g && !flow.isStopped && verif?.etat === 'verifie' && verif.vue !== 'rien' && !!rapport

/** L'URL de la PR ou de la MR : celle déjà ouverte, sinon celle que la forge crée ; l'étape et sa sortie si la création échoue. */
async function demandeOuverte(cx: LivraisonCx, racine: string, ops: OpsForge, ouverte: string | undefined, o: Parameters<OpsForge['creer']>[0]): Promise<{ url: string } | { etape: string; sortie: string }> {
  if (ouverte) return { url: ouverte }
  const creation = await commande(cx, racine, ops.creer(o), 60_000)
  const url = ops.lireUrl(creation.stdout) ?? ops.lireUrl(creation.sortie)
  if (creation.ok && url) return { url }
  return { etape: `${ops.cli} ${ops.nom.toLowerCase()} create`, sortie: creation.sortie }
}

/**
 * La livraison d'un flow vérifié sur GitHub (PR, gh) ou GitLab (MR, glab, auto-hébergé compris) : sur l'accord de
 * l'utilisateur, revo-flow crée la branche si besoin (revo/<titre> depuis une branche protégée), commite les seuls fichiers du
 * flow, pousse la branche en la nommant et ouvre la PR ou la MR avec le rapport en description (ou pousse sur celle qui est
 * déjà ouverte). Il ne fusionne jamais. Chaque étape qui échoue arrête la livraison et le dit dans un toast ; rien n'est
 * défait. Sans gh ou glab connecté, hors GitHub et GitLab, sans personne à qui demander : rien.
 */
export async function livrer(cx: LivraisonCx, flow: Flow, verif: VerifJournal | undefined, g: Gate | undefined, rapport: string | undefined) {
  if (!livrable(cx, flow, verif, g, rapport) || !rapport) return
  // Le worktree voisin où le flow a écrit (v3.15) : la livraison part de là.
  const racine = racineDe(g)
  const git = (args: string[], timeoutMs?: number) => commande(cx, racine, ['git', '-c', 'core.quotepath=false', ...args], timeoutMs)
  const connectee = await forgeConnectee(cx, racine)
  if (!connectee) return
  const { ops, repo } = connectee
  const lecture = await git(['status', '--porcelain', '-z', '--untracked-files=all'])
  if (!lecture.ok) return
  const statut = parseStatus(lecture.stdout)
  const marques = (await cx.entrees()).map(x => relTo(racine, x.path)).filter((p): p is string => !!p && !/^(~|\.\.)(\/|$)/.test(p))
  const { fichiers, dejaSales, horsOutils } = fichiersDeLivraison(marques, statut, departDe(g))
  if (!fichiers.length) return
  const courante = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()
  if (!courante) return
  const base = await brancheDefautDe(cx, racine, ops, repo)
  if (!base) {
    cx.toast(`revo-flow : branche par défaut du dépôt illisible (ni origin/HEAD, ni ${ops.cli} repo view) : pas de ${ops.nom} proposée.`)
    return
  }
  const existantes = (await git(['branch', '-a', '--format=%(refname:short)'])).stdout.split(/\r?\n/)
  const { branche, nouvelle } = brancheDeLivraison(courante, base, flow.title, existantes)
  // Une branche de travail qui suit une autre branche d'origin (wip → origin/feature-login) pousse là, où sa PR ou sa MR est ouverte.
  const amont = nouvelle ? undefined : (await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])).stdout.trim()
  const cible = cibleDistante(amont, branche)
  const reference = amont ? '@{upstream}' : `origin/${base}`
  const enAvance = Number.parseInt((await git(['rev-list', '--count', `${reference}..HEAD`])).stdout.trim(), 10) || 0
  const ouverte = nouvelle ? undefined : ops.lireOuverte((await commande(cx, racine, ops.ouverte(cible, repo), 30_000)).stdout)
  // La description, prête avant tout commit : le rapport, coupé s'il dépasse ce que la forge accepte. gh la lit dans un fichier
  // (<titre>.pr.md quand elle est coupée) ; glab la reçoit en argument, mesurée une fois échappée pour Windows.
  const description = await corpsDeLivraison(cx, ops, rapport)
  if (!description) return
  const { texteRapport, corps, fichierCorps } = description
  const q = questionPorte(questionLivraison({ nom: ops.nom, titre: flow.title, branche, nouvelle, base, fichiers, dejaSales, horsOutils, enAvance, ...(ouverte ? { prExistante: ouverte } : {}) }), verif?.vue === 'aveugle')
  const { answer } = await cx.askHow(q.question, q.options, { headless: LIVRER_NON, dismissed: LIVRER_NON })
  if (answer === LIVRER_NON || !q.options.includes(answer)) return
  const echec = (etape: string, sortie: string) =>
    cx.toast(`revo-flow : livraison arrêtée à « ${etape} » : ${sortie.split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 200)}`)
  if (nouvelle) {
    const r = await git(['switch', '-c', branche])
    if (!r.ok) return echec(`git switch -c ${branche}`, r.sortie)
  }
  const ajout = await git(['add', '-A', '--', ...fichiers])
  if (!ajout.ok) return echec('git add', ajout.sortie)
  const sujets = (await git(['log', '--format=%s', '-10'])).stdout.split(/\r?\n/)
  const commit = await git(['commit', '-m', messageCommit(flow.title, flow.summary, sujets), '--', ...fichiers], 120_000)
  if (!commit.ok) return echec('git commit', commit.sortie)
  // Sans amont, -u le pose ; avec un amont, il est gardé tel quel (on pousse là où il pointe).
  const push = await git(['push', ...(amont ? [] : ['-u']), 'origin', `${branche}:${cible}`], 180_000)
  if (!push.ok) return echec(`git push origin ${branche}:${cible}`, push.sortie)
  const brouillon = answer === LIVRER_BROUILLON
  const ouverture = await demandeOuverte(cx, racine, ops, ouverte, { base, branche: cible, titre: flow.title, fichier: fichierCorps, texte: corps.texte, brouillon, ...(repo ? { repo } : {}) })
  if (!('url' in ouverture)) return echec(ouverture.etape, ouverture.sortie)
  const url = ouverture.url
  // Sous Windows, le suivi de /ship ne démarre pas : le rapport et le message de fin ne le promettent pas.
  const windows = await cx.isWindows()
  if (texteRapport) await cx.fs.write(rapport, `${texteRapport.trimEnd()}\n${ligneRapport(url, cible, brouillon, !!ouverte, ops.nom, windows)}`).catch(cx.avale('livraison.rapport'))
  await cx.setFlow(f => (f.id === flow.id ? { ...f, livraison: { url, branche: cible } } : f))
  const fin = finLivraison({ nom: ops.nom, url, brouillon, existante: !!ouverte, base, windows })
  cx.toast(`revo-flow · « ${flow.title} » : ${fin}`)
  await cx.notify(`« ${flow.title} » : ${fin.split('. ')[0]}`)
}

/** La ligne Livraison de doctor : forge du remote origin, gh ou glab présent et connecté, branche par défaut. Lectures seulement. */
export async function livraisonDispo(cx: LivraisonCx, racine: string): Promise<string> {
  if (!cx.opts.livraison) return doctorLivraison({ option: false, forge: { forge: 'autre' } })
  const depot = await forgeDuDepot(cx, racine, true)
  const forge = depot.forge
  const ops = forge.forge === 'autre' ? undefined : OPS[forge.forge]
  const defaut = ops ? await brancheDefautDe(cx, racine, ops, depot.projet ? repoPour(ops.cli, depot.projet) : undefined) : undefined
  return doctorLivraison({ option: true, forge, gh: depot.gh, glab: depot.glab, ...(ops ? { detail: depot.detail[ops.cli] } : {}), ...(defaut ? { defaut } : {}) })
}
