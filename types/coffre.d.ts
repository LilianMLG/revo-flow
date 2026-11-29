/** Les options du coffre, lues dans celles du plugin (coffre, coffreEcriture, coffreDossier, coffreExclus). */
export type CoffreOptions = {
  /** Les chemins des coffres tels que saisis (« ; » les sépare) ; vide : l'intégration est éteinte. */
  chemins: string[]
  /** Faux : coffre en lecture seule, ni outil noter ni note de flow. */
  ecriture: boolean
  /** Le dossier des notes de flow, relatif au premier coffre. */
  dossier: string
  /** Les dossiers exclus de la lecture, relatifs au coffre. */
  exclus: string[]
}

/** Une note du coffre : ce que l'index en garde, rien de plus que le texte lu. */
export type CoffreNote = {
  /** Relatif au coffre, séparé par « / ». */
  chemin: string
  /** Le nom du fichier sans « .md » : c'est ainsi qu'Obsidian résout un lien wiki. */
  nom: string
  aliases: string[]
  /** Les tags du frontmatter et les #tags du corps, sans le « # ». */
  tags: string[]
  type?: string
  /** 120 caractères au plus : la description, sinon la première phrase du corps. */
  resume: string
  titres: string[]
  /** Les noms cibles des liens wiki sortants (frontmatter et corps). */
  liens: string[]
  /** Le texte sans frontmatter. */
  corps: string
  /** `revo-flow: toujours` : toujours servie. */
  epingle?: 'toujours'
}

export type CoffreIndex = {
  /** Le nom du dossier du coffre. */
  coffre: string
  racine: string
  notes: CoffreNote[]
  /** Nom d'une note → les noms des notes qui la lient. */
  retroliens: Record<string, string[]>
  /** Le parcours a été coupé (trop de notes ou trop long). */
  tronque: boolean
  /** Les chemins des notes écartées par « revo-flow: non » ou le tag « prive » : l'outil répond qu'elles sont exclues, sans les lire. */
  exclues?: string[]
}

export type CoffreHit = {
  note: CoffreNote
  score: number
  /** Pourquoi elle sort : « nom », « alias », « tag », « titre », « contenu », « lien depuis X », « projet », « épinglée ». */
  raison: string
}

/** Pourquoi la note de flow n'est pas écrite, ou « filet » : écrite sans noter, du calculé seul. */
export type CoffreRaison = 'filet' | 'lecture-seule' | 'illisible' | 'arrete' | 'erreur'

/** Ce que le coffre a fait pendant un flow : notes servies, tokens injectés, note de flow écrite ou pourquoi non ; absent sans coffre. */
export type CoffreBilan = {
  /** Les noms des notes servies (brief, extraits d'agents, lire), sans doublon. */
  servies: string[]
  /** Les tokens de tout ce que le coffre a injecté (brief, extraits, chercher, lire). */
  injecte: number
  /** Le chemin de la note de flow écrite ; absent si elle ne l'est pas. */
  ecrite?: string
  raison?: CoffreRaison
  /** Le message d'une écriture ratée (raison erreur), masqué. */
  erreur?: string
}

/** Un coffre vu par /revo-flow doctor : son nom, ses notes si l'index est en mémoire, ou pourquoi il est illisible. */
export type CoffreDoctor = {
  nom: string
  /** Le nombre de notes de l'index gardé en mémoire ; absent : pas encore indexé. */
  notes?: number
  tronque?: boolean
  /** Pourquoi le coffre est illisible (chemin refusé, introuvable, pas un dossier) ; absent s'il est lisible. */
  raison?: string
}

export type CoffreRecherche = {
  hits: CoffreHit[]
  /** Les premières lignes utiles des notes de conventions : comment écrire dans ce coffre. */
  conventions: string[]
}
