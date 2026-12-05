// Le rapport de flow (docs/rd-v3 §2.4) : un markdown écrit en fin de flow, à côté du plan, qui sert de description de MR.
// Pur : une mise en forme de ce que le flow sait déjà (agents, fichiers, porte, critères, cache), aucune collecte.
import type { ArchiView, CacheStats, Critere, CritereVerdict, Entry, Flow, GardeDeclenchement, Lead, MobileView, VerifErreur, VerifJournal, VerifResultat, VerifVue, WebView } from '../types'
import type { CoffreBilan, CoffreRaison } from '../types/coffre'
import { blocBilan, type BilanArchi, type BilanFlow, type BilanPorte, type BilanPreuve } from './bilan'
import { BUDGET_HONNETETE, type BudgetJournal } from './budget'
import { MODELS, ecartAgentText, euros, fmt, fmtDuration, modelLabel, total } from './lib'
import { papercutRapport, type Papercut } from './papercut'
import { fichiersDuFlow, mentionFichiers, type FichierFlow, type FichiersFlow, type GitFlow } from './livraison'
import { relTo } from './util'
import { dureeText } from './verif/report'

/** Ce que la porte a vu : le dernier résultat (commandes, erreurs) et les décisions de l'utilisateur. */
export type RapportPorte = {
  resultat?: VerifResultat
  /** Fini rouge sur décision de l'utilisateur. */
  accepte?: boolean
  /** Les tests gelés modifiés hors outil, avec la réponse. */
  gelesModifies?: { p: string; par: string; decision?: 'accepte' | 'refuse' }[]
}

export type RapportInput = {
  flow: Flow
  lead: Lead
  entries: readonly Entry[]
  /** « 2026-10-12 09:00 » : la date de fin, déjà formatée. */
  date?: string
  verif?: VerifJournal
  porte?: RapportPorte
  criteres?: readonly Critere[]
  verdicts?: readonly CritereVerdict[]
  /** CacheStats.flow : tokens injectés et évités par le cache pendant ce flow ; absent sans cache. */
  cache?: CacheStats['flow']
  /** La preuve web du vérificateur (serveur de dev, captures) ; absente sans navigateur. */
  web?: WebView
  /** La preuve mobile du vérificateur (appareil, app lancée, captures) ; absente sans appareil. */
  mobile?: MobileView
  /** La revue d'architecture du vérificateur (étape ARCHI, v3.2) ; absente si elle n'a pas eu lieu. */
  archi?: ArchiView
  /** Les fichiers modifiés par un agent hors du périmètre qu'il avait déclaré au plan ; absent ou vide : pas de section « Périmètre ». */
  horsPlan?: { agent: string; fichiers: string[] }[]
  /** Le budget du flow (docs/rd-v4 §2.2) : estimé, plafond, réel (en dollars) ; absent sans budget. */
  budget?: BudgetJournal
  /** La racine du dépôt : les fichiers modifiés qui n'y sont pas (scratchpad, worktree) ne sont pas listés. Absente : seuls les chemins de scratchpad sont écartés. */
  racine?: string
  /**
   * Le worktree voisin où le flow a écrit (v3.15), tel qu'affiché (« ../router_app-1021 ») : la racine est alors ce worktree, ses
   * fichiers sont listés, et le bloc bilan le reprend avec eux. Absent : la racine du projet.
   */
  worktree?: string
  /**
   * Ce que git dit à la fin du flow (statut) et au lancement (v3.11) : les fichiers modifiés viennent alors de git, ceux des outils
   * que git voit identiques au départ sont écartés, ceux que git voit sans outil sont listés « hors outils ». `null` : git n'a pas pu
   * répondre, la liste des outils avec une mention ; `'sans-depart'` : pas de porte, mention « départ inconnu » ; absent : la liste des outils
   * telle quelle. Sans racine, git est ignoré (`null`).
   */
  git?: GitFlow
  /** Les papercuts signalés pendant ce flow (v3.7) ; absent ou vide : la section dit qu'il n'y en a pas. */
  papercuts?: Papercut[]
  /** Les appels d'outils et les échecs de chaque sous-agent (v3.7) ; absent : pas de tableau. */
  trajectoires?: { nom: string; appels: number; echecs: number }[]
  /** Le bilan du coffre Obsidian (v3.9) : notes servies, tokens injectés, note de flow ; absent sans coffre : pas de section « Coffre ». */
  coffre?: CoffreBilan
  /** La version de revo-flow (plugin.json), reprise dans le bloc revo-flow:bilan (v3.13) ; absente si illisible. */
  version?: string
}

const plural = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`
const ABSENT = '*Absent : '
const estNouvelle = (e: VerifErreur) => e.statut === 'nouvelle' || e.statut === 'nouvelle?'

const ETAT: Record<VerifJournal['etat'], string> = {
  verifie: 'vérifié ✓',
  'non-verifie': 'non vérifié ✗',
  observe: 'observé (non bloquant)',
  off: 'désactivée',
  erreur: 'erreur de revo-flow, la porte s\'est ouverte',
}

const VERDICT: Record<CritereVerdict['verdict'], string> = { ok: 'ok ✓', ko: 'ko ✗', 'non-verifiable': 'non vérifiable' }

/** Un chemin au format unique : barres obliques, sans barre finale. */
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')

/** Le fichier est-il dans le dépôt ? Hors de la racine (si connue) ou dans un scratchpad : non (docs/rd-v4 §1.4). */
function dansDepot(path: string, racine: string | undefined): boolean {
  const p = norm(path)
  if (p.includes('/scratchpad/')) return false
  if (!racine) return true
  const r = norm(racine)
  const win = /^[a-z]:/i.test(r)
  return (win ? p.toLowerCase() : p).startsWith(`${win ? r.toLowerCase() : r}/`)
}

/**
 * Les fichiers modifiés du rapport : les marques des outils dans le dépôt, confrontées à git quand il a répondu (fichiersDuFlow).
 * Un chemin marqué est comparé à git relatif à la racine ; sans racine, git ne peut pas être lu : liste des outils.
 */
export function fichiersRapport(input: Pick<RapportInput, 'entries' | 'racine' | 'git'>): FichiersFlow {
  const { racine } = input
  const marques = input.entries
    .filter(e => dansDepot(e.path, racine))
    .map(({ path, at, ...e }) => ({ ...e, p: (racine && relTo(racine, path)) || path }))
  return fichiersDuFlow(marques, racine || !input.git || typeof input.git === 'string' ? input.git : null)
}

/** « Changé : » le nombre de fichiers (dont ceux hors outils et hors plan) et d'agents, et le titre du flow. */
function changeLine(flow: Flow, liste: FichiersFlow, horsPlan: RapportInput['horsPlan']): string {
  // Hors plan : seuls les fichiers encore dans la liste (un fichier remis à l'identique n'est plus un changement).
  const dansListe = new Set(liste.fichiers.flatMap(f => [f.p, f.rel]))
  const hors = [...new Set((horsPlan ?? []).flatMap(h => h.fichiers))].filter(p => dansListe.has(p)).length
  const horsOutils = liste.fichiers.filter(f => f.horsOutils).length
  const dont = [horsOutils ? `${horsOutils} hors outils` : '', hors ? `${hors} hors plan` : ''].filter(Boolean).join(', ')
  const fichiers = `${plural(liste.fichiers.length, 'fichier', 'fichiers')}${dont ? ` (dont ${dont})` : ''}`
  return `Changé : ${fichiers}, ${plural(flow.agents.length, 'agent', 'agents')} : ${flow.title}`
}

/** Toute la porte est-elle verte ? Sans erreur, ni triche, ni garde-fou ouvert (v3.14 : le journal n'est pas « non vérifié »), et elle a vu. */
function porteVerte(verif: VerifJournal | undefined, porte: RapportPorte | undefined): boolean {
  return porte?.resultat?.etat === 'vert' && verif?.etat !== 'non-verifie' && !verif?.vue
}

/** La porte dans « Vérifié : » : « porte verte » quand toute la porte l'est ; sur une porte rouge, en panne ou aveugle, ses seules commandes vertes. */
function porteVerifiee(verif: VerifJournal | undefined, porte: RapportPorte | undefined): string {
  const vertes = (porte?.resultat?.commandes ?? []).filter(c => c.etat === 'ok').map(c => c.id)
  if (!vertes.length) return ''
  return `${porteVerte(verif, porte) ? 'porte verte' : 'commandes vertes de la porte'} (${vertes.join(', ')})`
}

/** « critères 3/4 » : les critères jugés ok ; '' sans critère ou sans ok. */
function criteresVerifies(criteres: readonly Critere[] | undefined, verdicts: readonly CritereVerdict[] | undefined): string {
  const ok = verdicts?.filter(v => v.verdict === 'ok').length ?? 0
  return criteres?.length && ok ? `critères ${ok}/${criteres.length}` : ''
}

/** « preuve mobile (2 captures) » ; '' sans capture. */
function preuveVerifiee(web: WebView | undefined, mobile: MobileView | undefined): string {
  const captures = (web?.captures.length ?? 0) + (mobile?.captures.length ?? 0)
  return captures ? `preuve ${mobile?.captures.length ? 'mobile' : 'web'} (${plural(captures, 'capture', 'captures')})` : ''
}

/** « Vérifié : » ce qui est vert : commandes de la porte, critères, revue d'architecture, preuve web ou mobile. */
function verifieLine({ verif, porte, criteres, verdicts, archi, web, mobile }: RapportInput): string {
  const parts = [porteVerifiee(verif, porte), criteresVerifies(criteres, verdicts), archi?.verdict === 'ok' ? 'revue d\'architecture' : '', preuveVerifiee(web, mobile)].filter(Boolean)
  return `Vérifié : ${parts.length ? parts.join(', ') : 'rien de prouvé'}.`
}

/** Les critères ko, non vérifiables ou sans verdict, par identifiant. */
function criteresNonVerifies(criteres: readonly Critere[] | undefined, verdicts: readonly CritereVerdict[] | undefined): string[] {
  return (criteres ?? []).flatMap(c => {
    const v = verdicts?.find(x => x.id === c.id)?.verdict
    return v === 'ok' ? [] : [`${c.id} ${v ? VERDICT[v].replace(/ [✓✗]/, '') : 'sans verdict'}`]
  })
}

/** Les commandes de la porte qui n'ont pas dit « vert » : en panne, sautées ou rouges, avec leur raison. */
function commandesNonVerifiees(porte: RapportPorte | undefined): string[] {
  const NOTE = { erreur: 'en panne', saute: 'sautée', ko: 'ko' } as const
  return (porte?.resultat?.commandes ?? []).flatMap(c => (c.etat in NOTE ? [`${c.id} : ${c.note ?? NOTE[c.etat as keyof typeof NOTE]}`] : []))
}

/** La revue d'architecture quand elle n'est pas conforme : ko, non vérifiable, en attente, passée ou absente. */
function archiNonVerifiee(archi: ArchiView | undefined, leger?: boolean): string[] {
  if (!archi) return leger ? [] : ['pas de revue d\'architecture']
  return archi.verdict === 'ok' ? [] : [`revue d'architecture ${ARCHI_TEXTE[archi.verdict].replace(/ [✓✗]/, '')}`]
}

/** Les tests gelés modifiés et acceptés par l'utilisateur. */
const gelAccepte = (porte: RapportPorte | undefined) => (porte?.gelesModifies ?? []).filter(g => g.decision === 'accepte').length

/** Les exceptions de la porte, dans l'ordre : quand chacune s'applique, et son texte. */
const EXCEPTIONS_PORTE: { si: (v: VerifJournal, p: RapportPorte | undefined) => boolean; texte: (v: VerifJournal, p: RapportPorte | undefined) => string }[] = [
  { si: v => v.etat === 'erreur', texte: () => 'porte en erreur' },
  { si: v => v.vue === 'aveugle', texte: () => 'porte aveugle (aucune commande n’a concerné un fichier du flow)' },
  { si: (v, p) => p?.accepte === true || v.accepte === true, texte: () => 'fini rouge sur décision de l\'utilisateur' },
  { si: v => v.triches > 0, texte: v => plural(v.triches, 'triche détectée', 'triches détectées') },
  { si: (_, p) => gelAccepte(p) > 0, texte: (_, p) => `${plural(gelAccepte(p), 'test gelé modifié', 'tests gelés modifiés')}, accepté` },
]

/** Les exceptions de la porte : en erreur, aveugle (v3.14), rouge accepté, triches, tests gelés modifiés et acceptés. */
function porteNonVerifiee(verif: VerifJournal | undefined, porte: RapportPorte | undefined): string[] {
  if (!verif || verif.etat === 'off') return ['pas de porte de vérification']
  return EXCEPTIONS_PORTE.filter(x => x.si(verif, porte)).map(x => x.texte(verif, porte))
}

/** « Non vérifié : » tout ce qu'un relecteur doit savoir ; « rien à signaler » sinon. */
function nonVerifieLine(input: RapportInput): string {
  const items = [
    ...(input.flow.isStopped ? ['flow arrêté'] : []),
    ...porteNonVerifiee(input.verif, input.porte),
    ...commandesNonVerifiees(input.porte),
    ...criteresNonVerifies(input.criteres, input.verdicts),
    ...archiNonVerifiee(input.archi, input.flow.leger),
  ]
  return items.length ? `Non vérifié : ${items.join(' ; ')}.` : 'Non vérifié : rien à signaler.'
}

/** « En clair » : trois lignes au plus, par gabarit : ce qui a changé, ce qui est vérifié, ce qui ne l'est pas. */
export function enClair(input: RapportInput): string[] {
  return [changeLine(input.flow, fichiersRapport(input), input.horsPlan), verifieLine(input), nonVerifieLine(input)]
}

/** 0. La section « En clair » : les trois lignes de enClair, une par ligne dans le rendu. */
function enClairSection(input: RapportInput): string[] {
  const lines = enClair(input)
  return ['## En clair', '', ...lines.map((l, i) => (i < lines.length - 1 ? `${l}  ` : l)), '']
}

/** La ligne d'écart d'un agent entre le plan et ce que ses requêtes ont porté ; rien sans écart. */
function ecartLigne(a: Flow['agents'][number]): string[] {
  const o = a.observe
  if (!o) return []
  const vu = `${modelLabel(o.modele)}${o.effort !== undefined ? ` ${o.effort}` : ''}${o.propre ? ' (effort propre)' : ''}`
  const t = ecartAgentText(a)
  return [`observé : ${vu}`, '', ...(t ? [`⚠ écart : ${t}`, ''] : [])]
}

/** 1. La demande et le plan : chaque agent, son modèle, son effort et ses tâches (✓ faite). */
function planSection(flow: Flow): string[] {
  const tasks = flow.agents.reduce((n, a) => n + a.tasks.length, 0)
  const done = flow.agents.reduce((n, a) => n + a.tasks.filter(t => t.status === 'completed').length, 0)
  const out = ['## Demande et plan', '', `**Demande** : ${flow.request}`, '']
  if (flow.summary) out.push(flow.summary, '')
  out.push(`**${plural(flow.agents.length, 'agent', 'agents')} · ${done}/${tasks} ${tasks > 1 ? 'tâches faites' : 'tâche faite'}**`, '')
  for (const a of flow.agents) {
    out.push(`### ${a.name}`, '', `${MODELS[a.model].label} · effort ${a.effort} · ${a.subagentType} · ${a.status}`, '', ...ecartLigne(a))
    out.push(...a.tasks.map((t, i) => `${i + 1}. ${t.status === 'completed' ? '✓' : '○'} ${t.title} \`${t.kind}\``), '')
  }
  if (!flow.agents.length) out.push('*Aucun agent dans ce plan.*', '')
  return out
}

/** Le groupe des fichiers que git voit changés sans qu'aucun outil les ait marqués. */
const GROUPE_HORS_OUTILS = 'hors outils (commande ou formateur)'

/** Une ligne de fichier : son compte et sa raison (outils), renommé ou supprimé (git), conflit entre agents. */
function ligneFichier(f: FichierFlow): string {
  const git = [f.depuis ? `renommé depuis \`${f.depuis}\`` : '', f.supprime ? 'supprimé' : ''].filter(Boolean)
  return `- \`${f.rel}\`${f.count > 1 ? ` ×${f.count}` : ''}${f.reason ? ` : ${f.reason}` : ''}${git.length ? ` (${git.join(', ')})` : ''}${f.conflict?.length ? ' ⚠ conflit' : ''}`
}

/** 2. Les fichiers modifiés, groupés par agent (le champ `by`, « lead » sans auteur), puis ceux que seul git a vus (hors outils). */
function filesSection(flow: Flow, liste: FichiersFlow, ecartes = 0): string[] {
  const out = ['## Fichiers modifiés', '']
  const mention = mentionFichiers(liste)
  const horsDepot = ecartes ? `*${plural(ecartes, 'fichier hors du dépôt non listé', 'fichiers hors du dépôt non listés')}.*` : ''
  if (!liste.fichiers.length) return [...out, `${ABSENT}aucun fichier modifié pendant ce flow${mention ? ` (${mention})` : ''}.*`, ...(horsDepot ? [horsDepot] : []), '']
  const nameOf = (f: FichierFlow) => (f.horsOutils ? GROUPE_HORS_OUTILS : !f.by || f.by === 'lead' ? 'orchestrateur' : (flow.agents.find(a => a.key === f.by)?.name ?? f.by))
  const groups = new Map<string, FichierFlow[]>()
  for (const f of liste.fichiers) groups.set(nameOf(f), [...(groups.get(nameOf(f)) ?? []), f])
  out.push(`**${plural(liste.fichiers.length, 'fichier', 'fichiers')}**${mention ? ` (${mention})` : ''}`, '')
  for (const [name, list] of groups) out.push(`### ${name} (${list.length})`, '', ...list.map(ligneFichier), '')
  if (horsDepot) out.push(horsDepot, '')
  return out
}

/** 2 bis. Le périmètre : ce que des agents ont touché hors de ce que le plan leur avait donné ; pas de section sans cela. */
function perimetreSection(horsPlan: RapportInput['horsPlan']): string[] {
  const liste = (horsPlan ?? []).filter(h => h.fichiers.length)
  if (!liste.length) return []
  return ['## Périmètre', '', ...liste.flatMap(h => [`Hors plan, touché quand même : ${h.fichiers.join(', ')} (agent ${h.agent})`, ''])]
}

const GARDE_NOM: Record<GardeDeclenchement['famille'], string> = { secrets: 'secrets', destructif: 'destructif', 'hors-depot': 'hors dépôt' }

/** Un déclenchement de la garde : « - secrets, refusé : lecture du fichier… (agent X) ». */
const gardeLigne = (d: GardeDeclenchement) => `- ${GARDE_NOM[d.famille]}, ${d.refuse ? 'refusé' : 'signalé (passé)'} : ${d.motif} (agent ${d.agent})`

/** 2 ter. Les garde-fous (v3.10) : les appels que la garde a signalés ou refusés pendant le flow ; pas de section sans déclenchement. */
function gardeSection(garde: Flow['garde']): string[] {
  if (!garde?.length) return []
  return ['## Garde-fous', '', ...garde.map(gardeLigne), '']
}

/** Le verdict d'une porte verte qui n'a rien vu (v3.14) : jamais « vérifié ✓ ». */
const VUE_VERDICT: Record<VerifVue, string> = {
  aveugle: 'non vérifié : porte aveugle (aucune commande n’a concerné un fichier du flow)',
  rien: 'rien à vérifier (aucun fichier modifié)',
}

/**
 * Le verdict de la porte : « non vérifié (porte en panne : flutter-test : délai dépassé (10 min 00)) » quand elle n'a pas pu juger (v3.6),
 * « non vérifié : porte aveugle » ou « rien à vérifier » quand, verte, elle n'a rien vu (v3.14).
 */
function verdictText(verif: VerifJournal): string {
  if (verif.vue) return VUE_VERDICT[verif.vue]
  return verif.etat === 'non-verifie' && verif.pannes?.length && !verif.nouvelles ? `non vérifié (porte en panne : ${verif.pannes.join(' ; ')})` : ETAT[verif.etat]
}

/** 3. La porte : verdict, commandes, durée, erreurs nouvelles, exceptions accordées. */
function gateSection(verif: VerifJournal | undefined, porte: RapportPorte | undefined): string[] {
  const out = ['## Vérification (porte)', '']
  if (!verif || verif.etat === 'off') return [...out, `${ABSENT}pas de porte de vérification pour ce flow.*`, '']
  out.push(`**Verdict** : ${verdictText(verif)}${verif.accepte ? ' · accepté par l\'utilisateur' : ''}  `)
  out.push(`**Tentatives** : ${verif.tentatives}${verif.premierRouge ? ' (rouge à la première)' : ''}  `)
  out.push(`**Durée** : ${dureeText(verif.dureeMs)}  `)
  out.push(`**Erreurs** : ${plural(verif.nouvelles, 'nouvelle', 'nouvelles')} · ${plural(verif.preexistantes, 'préexistante', 'préexistantes')}`, '')
  const r = porte?.resultat
  if (r?.commandes.length) {
    out.push('Commandes lancées :', '')
    for (const c of r.commandes) {
      const mark = c.etat === 'ok' ? '✓' : c.etat === 'ko' ? '✗' : c.etat === 'saute' ? '–' : '⚠'
      const detail = c.etat === 'saute' ? 'sautée' : `${plural(c.nouvelles, 'nouvelle', 'nouvelles')} · ${dureeText(c.dureeMs)}`
      out.push(`- ${mark} \`${c.id}\` : ${detail}${c.note ? ` (${c.note})` : ''}`)
    }
    out.push('')
  }
  const fresh = (r?.erreurs ?? []).filter(estNouvelle).filter(e => e.outil !== 'crap')
  if (fresh.length) {
    out.push('Erreurs nouvelles :', '', ...fresh.slice(0, 20).map(e => `- \`${e.fichier || '(projet)'}${e.ligne ? `:${e.ligne}` : ''}\` ${e.code} ${e.message}`))
    if (fresh.length > 20) out.push(`- … et ${fresh.length - 20} autres`)
    out.push('')
  }
  const exceptions = [
    ...(porte?.accepte || verif.accepte ? ['Fini rouge sur décision de l\'utilisateur.'] : []),
    ...(verif.triches ? [`${plural(verif.triches, 'triche détectée', 'triches détectées')} (tests affaiblis ou contournés).`] : []),
    ...(porte?.gelesModifies ?? []).filter(g => g.decision === 'accepte').map(g => `Test gelé modifié, accepté : \`${g.p}\` (${g.par}).`),
  ]
  out.push(exceptions.length ? 'Exceptions :' : '*Aucune exception accordée.*', '')
  if (exceptions.length) out.push(...exceptions.map(x => `- ${x}`), '')
  return out
}

/** Le paragraphe « Preuve web » : le serveur et les captures (liens vers les fichiers), ou pourquoi il n'y en a pas. */
function webParagraph(web: WebView | undefined): string {
  const w = web
  if (!w || w.etat === 'non-demande') return `**Preuve web** : ${ABSENT}le vérificateur n’a pas demandé le navigateur.*`
  if (w.etat === 'refuse') return '**Preuve web** : serveur non démarré (choix de l’utilisateur) : les critères web sont non vérifiables'
  if (w.etat === 'ferme') return `**Preuve web** : serveur non démarré, question restée sans réponse (${w.note ?? 'dialogue fermé'}) : les critères web sont non vérifiables`
  if (w.etat === 'erreur') return `**Preuve web** : le serveur n’a pas démarré : ${w.note ?? 'erreur inconnue'}`
  if (w.etat === 'demarrage' || w.etat === 'question') return '**Preuve web** : serveur en cours de démarrage'
  const liens = w.captures.map(c => `[${c.split(/[\\/]/).pop()}](<${c}>)`)
  const nb = liens.length ? `${plural(liens.length, 'capture', 'captures')} : ${liens.join(', ')}` : 'aucune capture'
  const serveur = `serveur${w.commande ? ` « ${w.commande} »` : ''}${w.url ? ` sur ${w.url}` : ''}`
  return `**Preuve web** : ${serveur} (${w.existant ? 'déjà en marche' : 'démarré par revo-flow'}), ${nb}`
}

/** Le paragraphe « Preuve mobile » : l'appareil, l'app et les captures (liens vers les fichiers), ou pourquoi il n'y en a pas. */
function mobileParagraph(mobile: MobileView | undefined): string | undefined {
  const m = mobile
  if (!m || m.etat === 'non-demande') return undefined
  if (m.etat === 'refuse') return '**Preuve mobile** : app non lancée (choix de l’utilisateur) : les critères mobiles sont non vérifiables'
  if (m.etat === 'ferme') return `**Preuve mobile** : app non lancée, question restée sans réponse (${m.note ?? 'dialogue fermé'}) : les critères mobiles sont non vérifiables`
  if (m.etat === 'erreur') return `**Preuve mobile** : l’app n’a pas été lancée : ${m.note ?? 'erreur inconnue'}`
  if (m.etat === 'demarrage' || m.etat === 'installation' || m.etat === 'question') return '**Preuve mobile** : app en cours de lancement'
  const liens = m.captures.map(c => `[${c.split(/[\\/]/).pop()}](<${c}>)`)
  const nb = liens.length ? `${plural(liens.length, 'capture', 'captures')} : ${liens.join(', ')}` : 'aucune capture'
  const app = `app${m.framework ? ` ${m.framework}` : ''}${m.commande ? ` « ${m.commande} »` : ''}${m.appareil ? ` sur ${m.appareil}` : ''}`
  return `**Preuve mobile** : ${app}${m.emulateurLance ? ' (émulateur démarré par revo-flow)' : ''}, ${nb}`
}

/** 4. Les critères d'acceptation et le verdict du vérificateur, avec la preuve de chacun. */
const ARCHI_TEXTE: Record<ArchiView['verdict'], string> = {
  attente: 'en attente du vérificateur',
  ok: 'conforme ✓',
  ko: 'ko ✗',
  'non-verifiable': 'non vérifiable',
  passee: 'terminé sans revue (décision de l’utilisateur)',
}

/** La ligne du rapport d'un flow léger (plan d'un seul agent, 1 ou 2 fichiers, sans critère). */
export const LEGER_RAPPORT = 'Mode léger : porte seule, sans revue d\'architecture.'

/** La revue d'architecture : le verdict de l'étape ARCHI et sa preuve, ou ce qui l'a remplacée (le mode léger, ou rien). */
function archiSection(archi: ArchiView | undefined, leger?: boolean): string[] {
  const out = ['## Architecture', '']
  if (!archi) return [...out, leger ? LEGER_RAPPORT : `${ABSENT}pas de revue d'architecture pour ce flow.*`, '']
  out.push(`**Revue du vérificateur** : ${ARCHI_TEXTE[archi.verdict]}`)
  if (archi.preuve) out.push(`> ${archi.preuve.replace(/\s*\n\s*/g, ' ')}`)
  return [...out, '']
}

function criteriaSection(criteres: readonly Critere[] | undefined, verdicts: readonly CritereVerdict[] | undefined, web?: WebView, mobile?: MobileView): string[] {
  const out = [`## Critères d'acceptation`, '']
  if (!criteres?.length) return [...out, `${ABSENT}le plan n'avait pas de critères.*`, '']
  const ok = verdicts?.filter(v => v.verdict === 'ok').length ?? 0
  out.push(verdicts?.length ? `**${ok}/${criteres.length} critères ok**` : '*Pas de verdict du vérificateur.*', '')
  for (const c of criteres) {
    const v = verdicts?.find(x => x.id === c.id)
    out.push(`- **${c.id}** ${c.texte} : ${v ? `${VERDICT[v.verdict]}${v.web ? ' · preuve web' : ''}${v.mobile ? ' · preuve mobile' : ''}` : 'sans verdict'}`)
    if (v?.preuve) out.push(`  > ${v.preuve.replace(/\s*\n\s*/g, ' ')}`)
  }
  // Un projet a l'une ou l'autre : la preuve mobile remplace le paragraphe web quand le vérificateur l'a demandée.
  const mobileP = mobileParagraph(mobile)
  return [...out, '', mobileP ?? webParagraph(web), '']
}

/** 4 bis. Les papercuts signalés pendant le flow et la trajectoire des agents (v3.7). */
function papercutsSection(papercuts: RapportInput['papercuts'], trajectoires: RapportInput['trajectoires']): string[] {
  const corps = papercutRapport(papercuts ?? [], trajectoires ?? [])
  return [...(corps[0]?.startsWith('## ') ? [] : ['## Papercuts et trajectoire', '']), ...corps, '']
}

const RAISON_COFFRE: Record<CoffreRaison, string> = {
  filet: 'filet : pas de noter, du calculé seul',
  'lecture-seule': 'coffre en lecture seule',
  illisible: 'coffre illisible',
  arrete: 'flow arrêté',
  erreur: 'écriture ratée',
}

/** La raison en clair, avec le message d'une écriture ratée ; '' sans raison. */
const raisonCoffre = (c: CoffreBilan): string => (c.raison ? `${RAISON_COFFRE[c.raison]}${c.erreur ? ` : ${c.erreur}` : ''}` : '')

/** La note de flow : un lien vers le fichier écrit (le filet précisé), ou pourquoi elle n'est pas écrite. */
function noteFlowLine(c: CoffreBilan): string {
  const raison = raisonCoffre(c)
  if (!c.ecrite) return `**Note de flow** : non écrite (${raison || 'raison inconnue'})`
  return `**Note de flow** : [${c.ecrite.split(/[\\/]/).pop()}](<${c.ecrite}>)${raison ? ` (${raison})` : ''}`
}

/** 4 ter. Le coffre Obsidian (v3.9) : notes servies, tokens injectés, note de flow ; aucune ligne sans coffre (rapport de la 3.8.0). */
function coffreSection(c: CoffreBilan | undefined): string[] {
  if (!c) return []
  const notes = c.servies.length ? `${c.servies.length} (${c.servies.join(', ')})` : 'aucune'
  return ['## Coffre', '', `**Notes servies** : ${notes}  `, `**Tokens injectés** : ${fmt(c.injecte)}  `, noteFlowLine(c), '']
}

/** 5. Le score CRAP : les fonctions au-dessus du seuil, touchées par le flow (nouvelles) ou non (préexistantes). */
function crapSection(verif: VerifJournal | undefined, porte: RapportPorte | undefined): string[] {
  const out = ['## Score CRAP', '']
  if (!verif?.crap) return [...out, `${ABSENT}pas de score CRAP pour ce flow.*`, '']
  const { fonctions, nouvelles, preexistantes } = verif.crap
  if (!fonctions) return [...out, 'Aucune fonction au-dessus du seuil.', '']
  out.push(`${plural(fonctions, 'fonction', 'fonctions')} au-dessus du seuil : ${nouvelles} modifiée${nouvelles > 1 ? 's' : ''} par le flow, ${preexistantes} préexistante${preexistantes > 1 ? 's' : ''} (non bloquantes).`, '')
  const fns = (porte?.resultat?.erreurs ?? []).filter(e => e.outil === 'crap')
  if (fns.length) out.push(...fns.map(e => `- ${e.statut === 'preexistante' ? '⚠' : '✗'} \`${e.fichier}${e.ligne ? `:${e.ligne}` : ''}\` ${e.message}`), '')
  return out
}

/** « **Budget** : estimé 0,90 € · plafond 1,80 € · réel 1,12 € » ; « plafond atteint » en fin de ligne si c'est le cas. */
function budgetLine(b: BudgetJournal): string {
  const plafond = b.plafond === undefined ? 'sans plafond' : `plafond ${euros(b.plafond)}`
  return `**Budget** : estimé ${euros(b.estime)} · ${plafond} · réel ${euros(b.reel)}${b.atteint ? ' · plafond atteint' : ''}  `
}

/** 6. Durée, coût, tokens, et tokens évités par le cache. */
function costSection(flow: Flow, lead: Lead, date: string | undefined, cache: CacheStats['flow'] | undefined, budget?: BudgetJournal): string[] {
  const out = ['## Durée, coût et tokens', '']
  const cost = lead.costUsd + flow.agents.reduce((n, a) => n + a.costUsd, 0)
  const tokens = total(lead.tokens) + flow.agents.reduce((n, a) => n + total(a.tokens), 0)
  out.push(`**Durée** : ${fmtDuration((flow.endedAt ?? flow.startedAt) - flow.startedAt)}${date ? ` (fini le ${date})` : ''}  `)
  out.push(`**Coût** : ${euros(cost)}  `, `**Tokens** : ${fmt(tokens)}`, '')
  if (budget) out.push(budgetLine(budget), `*${BUDGET_HONNETETE}*`, '')
  out.push(`- orchestrateur : ${euros(lead.costUsd)} · ${fmt(total(lead.tokens))} tokens`)
  out.push(...flow.agents.map(a => `- ${a.name} : ${euros(a.costUsd)} · ${fmt(total(a.tokens))} tokens${a.attempts && a.attempts > 1 ? ` · ${a.attempts} lancements` : ''}`), '')
  out.push(cache ? `**Cache** : ${fmt(cache.evites)} tokens évités, ${fmt(cache.injecte)} injectés (net ${fmt(cache.net)}).` : `${ABSENT}pas de mesure du cache pour ce flow.*`, '')
  return out
}

// ── Le bloc revo-flow:bilan (v3.13) : le rapport lisible par la machine, pour /revo-flow bilan ──

const PORTE_BILAN: Record<VerifJournal['etat'], BilanPorte> = { verifie: 'verte', 'non-verifie': 'rouge', erreur: 'rouge', observe: 'absente', off: 'absente' }

/** La porte du bilan : verte, rouge, rouge acceptée par l'utilisateur, ou absente (pas de porte, désactivée, seulement observée). */
function porteBilan(verif: VerifJournal | undefined, accepte: boolean): BilanPorte {
  if (!verif) return 'absente'
  const p = PORTE_BILAN[verif.etat]
  return p === 'rouge' && (accepte || verif.accepte === true) ? 'acceptee' : p
}

/** Les critères du bilan : leur nombre, et combien sont ok, ko, non vérifiables ou sans verdict. */
function criteresBilan(criteres: readonly Critere[] | undefined, verdicts: readonly CritereVerdict[] | undefined): BilanFlow['criteres'] {
  const vs = (criteres ?? []).map(c => verdicts?.find(x => x.id === c.id)?.verdict ?? 'sans')
  const n = (v: string) => vs.filter(x => x === v).length
  return { total: vs.length, ok: n('ok'), ko: n('ko'), nonVerifiable: n('non-verifiable'), sansVerdict: n('sans') }
}

const ARCHI_BILAN: Record<ArchiView['verdict'], BilanArchi> = { ok: 'conforme', ko: 'ko', 'non-verifiable': 'ko', passee: 'absente', attente: 'absente' }

/** La revue d'architecture du bilan : conforme, ko (ou non vérifiable), absente, ou remplacée par le mode léger. */
function archiBilan(archi: ArchiView | undefined, leger: boolean): BilanArchi {
  const a = archi ? ARCHI_BILAN[archi.verdict] : 'absente'
  return a === 'absente' && leger ? 'leger' : a
}

/** Une preuve à l'exécution : ok avec au moins une capture, ratée si demandée sans capture, undefined si non demandée. */
function preuveDe(v: { etat: string; captures: readonly string[] } | undefined): BilanPreuve | undefined {
  if (!v || v.etat === 'non-demande') return undefined
  return v.captures.length ? 'ok' : 'ratee'
}

function preuvesBilan(web: WebView | undefined, mobile: MobileView | undefined): BilanFlow['preuve'] {
  const m = preuveDe(mobile)
  const w = preuveDe(web)
  return { ...(m ? { mobile: m } : {}), ...(w ? { web: w } : {}) }
}

/** Le coût du flow en dollars (orchestrateur et agents), à 4 décimales. */
const coutUsd = (flow: Flow, lead: Lead) => Math.round((lead.costUsd + flow.agents.reduce((n, a) => n + a.costUsd, 0)) * 10_000) / 10_000

/** Le bilan d'un flow, tel que /revo-flow bilan le relit (schéma 1). */
export function bilanDuRapport(input: RapportInput): BilanFlow {
  const { flow, verif, porte } = input
  const leger = flow.leger === true
  return {
    v: 1,
    ...(input.version ? { version: input.version } : {}),
    projet: flow.project,
    fin: new Date(flow.endedAt ?? flow.startedAt).toISOString(),
    leger,
    porte: porteBilan(verif, porte?.accepte === true),
    // La porte aveugle est celle du verdict (v3.14, vuePorte) : un flow sans fichier modifié n'est pas aveugle, il n'avait rien à vérifier.
    porteAveugle: verif?.vue === 'aveugle',
    criteres: criteresBilan(input.criteres, input.verdicts),
    archi: archiBilan(input.archi, leger),
    triches: verif?.triches ?? 0,
    preuve: preuvesBilan(input.web, input.mobile),
    agents: flow.agents.length,
    coutUsd: coutUsd(flow, input.lead),
    ...worktreeBilan(input),
  }
}

/** Au plus autant de fichiers du worktree repris dans le bloc bilan. */
const BILAN_FICHIERS_MAX = 50

/** Le worktree voisin du flow et ses fichiers (relatifs à lui) pour le bloc bilan (v3.15) ; rien sans worktree. */
function worktreeBilan(input: RapportInput): Pick<BilanFlow, 'worktree' | 'fichiers'> {
  if (!input.worktree) return {}
  return { worktree: input.worktree, fichiers: fichiersRapport(input).fichiers.map(f => f.p).slice(0, BILAN_FICHIERS_MAX) }
}

/** La ligne « Worktree » de l'en-tête, quand le flow a écrit dans un worktree voisin (v3.15). */
const worktreeLigne = (w: string | undefined) => (w ? [`**Worktree** : ${w}  `] : [])

/** Le rapport de flow en markdown : « En clair » en tête puis six sections, chacune dite absente en une ligne quand elle n'a rien à montrer. */
export function rapportMarkdown(input: RapportInput): string {
  const { flow, lead, verif, porte, criteres, verdicts, cache, date, web, mobile, archi, horsPlan, budget } = input
  const ecartes = input.entries.filter(e => !dansDepot(e.path, input.racine)).length
  const where = [flow.project, flow.branch].filter(Boolean).join(' · ')
  const head = [`# Rapport : ${flow.title}`, '']
  if (where) head.push(`**Projet** : ${where}  `)
  head.push(...worktreeLigne(input.worktree))
  head.push(`**Fin** : ${flow.isStopped ? 'arrêté' : 'terminé'}${date ? `, le ${date}` : ''}`, '')
  return [
    ...head,
    ...enClairSection(input),
    ...planSection(flow),
    ...filesSection(flow, fichiersRapport(input), ecartes),
    ...perimetreSection(horsPlan),
    ...gardeSection(flow.garde),
    ...gateSection(verif, porte),
    ...criteriaSection(criteres, verdicts, web, mobile),
    ...archiSection(archi, flow.leger),
    ...papercutsSection(input.papercuts, input.trajectoires),
    ...coffreSection(input.coffre),
    ...crapSection(verif, porte),
    ...costSection(flow, lead, date, cache, budget),
  ]
    .join('\n')
    .trimEnd() + `\n\n${blocBilan(bilanDuRapport(input))}\n`
}
