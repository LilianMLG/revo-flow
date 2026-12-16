/** L'état partagé du mod : flow, agents, tâches, orchestrateur et tokens. */
export type ModelKey = 'haiku' | 'sonnet' | 'opus'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh'
export type TaskKind = 'analyse' | 'codage' | 'test' | 'review' | 'doc' | 'deploy'
export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

/** Une tâche confiée à un sous-agent par l'orchestrateur. */
export type FlowTask = { title: string; kind: TaskKind; status: TaskStatus }

/** Ce qu'un agent fait en direct : action en cours, dernières actions, fichier touché. */
export type Activity = {
  doing?: string
  isDoing?: boolean
  history?: string[]
  filePath?: string
  reason?: string
}

export type Tally = { input: number; output: number; cacheRead: number; cacheWrite: number }

/** Un sous-agent prévu par le plan : son modèle, son effort et SES tâches. */
export type FlowAgent = Activity & {
  key: string
  name: string
  role: string
  subagentType: string
  model: ModelKey
  effort: Effort
  why: string
  tasks: FlowTask[]
  /** Les clés des agents du plan qui doivent avoir fini avant lui (« apres ») ; absent sans dépendance. */
  after?: string[]
  /** Les chemins ou motifs glob, relatifs à la racine, qu'il prévoit de modifier (« fichiers »), 20 au plus ; absent sans déclaration. */
  files?: string[]
  /** Les fichiers (relatifs à la racine) qu'il a modifiés hors de ses « fichiers » : signalés une fois chacun, repris dans le rapport. */
  horsPlan?: string[]
  /** Connu une fois l'agent lancé. */
  agentId?: string
  /**
   * L'id de son dernier lancement, gardé quand il quitte son lancement (attente, relance) : l'orchestrateur peut le
   * reprendre avec SendMessage, contexte compris, et revo-flow le reconnaît à son premier tour.
   */
  lastAgentId?: string
  /** Le modèle réellement utilisé (identifiant complet). */
  modelId?: string
  /** Le dernier modèle et effort vus sur une requête de l'agent (après réécriture) ; propre : il garde l'effort de son fichier d'agent. */
  observe?: { modele: string; effort?: string; propre?: true }
  /** blocked : son tour est fini, mais il attend le travail d'un autre agent (waitingFor) ; revo-flow le relance ensuite. */
  status: 'waiting' | 'running' | 'blocked' | 'done' | 'failed'
  /**
   * Ce qu'il attend, signalé avec l'outil step (statut attente) : key = la clé de l'agent prévu s'il est reconnu,
   * name = ce que l'agent a écrit (ou le nom de l'agent reconnu), since = l'heure du signalement.
   */
  waitingFor?: { key?: string; name: string; since: number }
  /** Vrai dès que l'agent a signalé lui-même une tâche. */
  hasReported?: boolean
  /** Son dernier tour s'est terminé ; il n'est fini que quand Claude Code le dit (il peut tourner encore en fond). */
  hasEndedTurn?: boolean
  tokens: Tally
  costUsd: number
  /** Lancé (agent.spawn accepté). */
  startedAt?: number
  /** Fini, en succès ou en échec. */
  endedAt?: number
  /** Dernier signe de vie : un appel d'outil ou une requête au modèle. */
  lastActiveAt?: number
  /** Nombre de lancements : 1 au premier, +1 à chaque relance. */
  attempts?: number
  /**
   * Il semble bloqué (v3.7) : outil du dernier échec, échecs d'outils de suite, heure de l'alerte. Effacé par le premier appel réussi
   * ou un nouveau lancement ; absent avec l'option papercuts à off.
   */
  bloque?: { outil: string; suite: number; depuis: number }
}

/**
 * planning : l'orchestrateur lit la demande et les specs (le panneau attend le plan d'exécution) ;
 * dispatch : le plan et les tâches sont posés, les agents apparaissent ; running : les agents travaillent ;
 * review : tous ont fini, l'orchestrateur vérifie ; done : terminé.
 */
export type Phase = 'planning' | 'dispatch' | 'running' | 'review' | 'done'

/**
 * Le budget d'un flow (v3.6), en dollars : l'estimation faite à la validation du plan (moyenne du journal ou valeur par défaut),
 * le plafond en cours (absent : aucun, option off ou « Laisser finir »), et ce qui a déjà été signalé, une fois par plafond.
 */
export type FlowBudget = {
  estime: number
  base: 'historique' | 'defaut'
  /** Les flows du journal sur lesquels l'estimation s'appuie (0 avec la valeur par défaut). */
  flows: number
  plafond?: number
  /** Le plafond pour lequel l'alerte à 80 % a été donnée. */
  alerte?: number
  /** Le plafond pour lequel la question à 100 % a été posée. */
  question?: number
  /** Le plafond a été atteint au moins une fois. */
  atteint?: boolean
}

/** Le coffre dans le journal des flows (v3.9) : notes servies, tokens injectés, chemin de la note de flow (null : non écrite). */
export type CoffreJournal = { servies: number; injecte: number; ecrite: string | null }

/** Ce que la garde a vu pendant un flow (v3.10) : la famille, le motif à montrer, qui a fait l'appel, et s'il a été refusé (sinon : signalé, il est passé). */
export type GardeDeclenchement = { famille: 'secrets' | 'destructif' | 'hors-depot'; motif: string; agent: string; refuse: boolean }

/** La garde dans le journal des flows (v3.10) : les appels signalés (passés) et les refus par famille ; absente avec l'option garde à off. */
export type GardeJournal = { avertis: number; refus: { secrets: number; destructif: number; horsDepot: number } }

export type Flow = {
  id: string
  request: string
  title: string
  summary: string
  project: string
  branch: string
  phase: Phase
  startedAt: number
  agents: FlowAgent[]
  /** Fermé à la main pendant ce flow : on ne le rouvre pas tout seul. */
  isPaneClosed?: boolean
  /** Passé en done. */
  endedAt?: number
  /** Le plan a été validé (ou n'avait pas à l'être) : en dispatch sans cela, il attend l'utilisateur. */
  isApproved?: boolean
  /** Le plan en markdown sur le disque (~/.claude/revo-flow/plans/<titre>.md), une fois posé. */
  planFile?: string
  /** Le rapport de fin de flow en markdown (~/.claude/revo-flow/rapports/<titre>.md), écrit quand la vérification est connue ; absent d'un flow arrêté. */
  rapportFile?: string
  /** La livraison (v3.4) : la PR ouverte ou mise à jour en fin de flow vérifié, et sa branche. */
  livraison?: { url: string; branche: string }
  /** Arrêté par l'utilisateur (Tout arrêter) : sa fin n'est ni une conclusion, ni une fiche à apprendre. */
  isStopped?: boolean
  /** Arrêté parce que le plafond du budget était atteint (réponse « Arrêter », ou sans personne à qui demander). */
  arret?: 'budget'
  /** Le budget du flow (v3.6), posé à la validation du plan ; absent avec l'option budget à off. */
  budget?: FlowBudget
  /** Les déclenchements de la garde pendant ce flow (v3.10), les 100 derniers ; absent sans déclenchement. */
  garde?: GardeDeclenchement[]
  /** Mode léger : un seul agent, 1 ou 2 fichiers déclarés, sans critère ; la porte suffit, sans revue d'architecture. */
  leger?: true
  /** Où lire les images jointes à la demande (v3.18) : la transcription, à partir de cet octet, sous ce prompt ; effacé une fois lu. */
  demande?: { chemin: string; octet: number; prompt: string }
  /** Les images jointes par l'utilisateur (v3.18), par leur chemin, pour le prompt des agents ; absent sans image. */
  images?: string[]
}

/** L'orchestrateur : le fil principal, sur le modèle de la session. */
export type Lead = Activity & { modelId: string; effort?: string; tokens: Tally; costUsd: number }

export type Tokens = { dayKey: string; weekKey: string; day: Tally; week: Tally }

export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

/** Un fichier modifié pendant le flow, avec la raison en une phrase. */
export type Entry = {
  path: string
  rel: string
  reason: string
  count: number
  at: number
  /** Qui l'a modifié en dernier : 'lead' ou la clé de l'agent. */
  by?: string
  /** Les clés des autres agents qui ont aussi touché ce fichier pendant qu'il tournait. */
  conflict?: string[]
}

/** Le dernier tour de l'orchestrateur : en cours (isLive, cumul via turn.step) puis figé par turn.complete. */
export type LastTurn = { at: number; durationMs: number; tokens: Tally; modelId: string; costUsd: number; isLive: boolean }

/** Fenêtre de contexte de l'orchestrateur. */
export type Context = { percent: number; tokens: number; window: number }

// Le cache projet, tel que l'état partagé le porte. Le contrat doit se suffire à lui-même (pas d'import) :
// ces types reprennent à l'identique ceux de types/cache.d.ts (graph.ts), qui restent la référence.

/** Un fichier servi par le cache pendant le flow courant. par = 'brief' | 'feature' | 'voisins' | 'chercher' ; poids : part comptée comme évitée (1 par défaut). */
export type CacheHit = { p: string; tok: number; feature?: string; frais: boolean; par: string; poids?: number }

/** Ce que le flow courant a lu et reçu du cache. */
export type FlowCache = {
  cle: string
  /** Le cache est actif pour ce flow. */
  cache: boolean
  servis: CacheHit[]
  /** Fichiers lus ; via 'bash' : lu par cat, sed -n, head ou tail. */
  lus: { p: string; tok: number; par: string; via?: 'bash' }[]
  /** Tokens renvoyés par Grep, Glob et les commandes Bash de lecture non attribuables à un fichier. */
  outils?: number
  /** Tokens injectés par le cache (brief et réponses de l'outil). */
  injecte: number
  feature?: string
}

/** Les données du cache pour le panneau et la bande (graph.ts computeStats). */
export type CacheStats = {
  projet: string
  cle: string
  fichiers: number
  features: number
  fraiches: number
  perimees: number
  parType: Record<string, number>
  indexe?: { commit: string; le: string }
  noeuds: { id: string; k: string; titre: string; niveau: 'fraiche' | 'partielle' | 'perimee'; hit?: string; tok: number }[]
  flow: { injecte: number; evites: number; net: number; lus: number; completude: number; feature?: string }
  cumul: { flows: number; evites: number; net: number }
  /** La mesure tirée du journal des flows : lus = moyenne par flow de (lus + outils). */
  mesure: {
    sans: { flows: number; lus: number }
    sansFiche: { flows: number; lus: number }
    avecFiche: { flows: number; lus: number }
    parFeature: { id: string; avant: { flows: number; lus: number }; apres: { flows: number; lus: number } }[]
  }
  build?: { feature: string; tokens: number; costUsd: number }
  /**
   * Indicateurs de vérification tirés du journal (absent si aucun flow vérifié). echappement : part (0 à 1) des flows observés rouges ;
   * premierRouge : part des flows dont la première porte est rouge ; attrapees : erreurs nouvelles des flows vérifiés ;
   * acceptes : flows finis rouges sur décision de l'utilisateur ; dureeMoyMs : durée moyenne de la porte.
   */
  verif?: { flows: number; echappement: number; premierRouge: number; attrapees: number; acceptes: number; dureeMoyMs: number }
}

// La vérification d'un flow (v2, docs/rd-v2/conception.md). Reprise à l'identique de types/verif.d.ts, qui reste la référence.

export type VerifMode = 'bloquer' | 'observer' | 'off'
/** qualite : le score CRAP des fonctions touchées (complexité × couverture, hooks/verif/crap.ts). */
export type VerifOutil = 'lint' | 'typage' | 'tests' | 'format' | 'generation' | 'qualite'
/** fichiers : reçoit les fichiers du flow ; lies : les tests liés aux fichiers du flow ; projet : tout le projet, une fois par porte. */
export type VerifPortee = 'fichiers' | 'lies' | 'projet'
export type VerifSource = 'ci' | 'script' | 'deduit' | 'orchestrateur'
/** bun-test : la sortie de `claude plugin test` (lignes « (fail) suite > nom » sous l'en-tête « fichier.test.ts: »). */
export type VerifFormat = 'eslint-json' | 'tsc' | 'vitest-json' | 'jest-json' | 'biome' | 'dart-machine' | 'flutter-json' | 'texte' | 'bun-test' | 'deno' | 'crap'
/** Une commande de vérification. argv sans shell, '{fichiers}' remplacé par les fichiers de la portée (relatifs au cwd) ; le préfixe Windows est ajouté à l'exécution. */
export type VerifCommande = {
  id: string
  outil: VerifOutil
  argv: string[]
  portee: VerifPortee
  format: VerifFormat
  source: VerifSource
  /** Motif glob : la commande ne tourne que si un fichier du flow y correspond (ex. '**\/*.graphql' pour le codegen). */
  declencheur?: string
  /** Moyenne glissante des durées, en ms. */
  dureeMs?: number
  /**
   * Tests liés avec '{fichiers}' : durée apprise par fichier passé, en ms (moyenne glissante, relevée d'un coup après un délai dépassé).
   * Sert à découper les lancements en paquets qui tiennent dans le délai, et au délai de chaque paquet. Absent : pas de découpe par durée.
   */
  dureeParFichierMs?: number
  /** Motifs de tests exclus (tests qui demandent un service). */
  exclus?: string[]
  /** D'où vient la commande, pour la question : « .gitlab-ci.yml », « script lint », « biome.json »… */
  origine?: string
  /** Seuil CRAP d'une commande qualite (30 par défaut, CRAP_SEUIL). */
  seuil?: number
}
export type VerifBase = { commit: string; le: string; commandes: string[]; signatures: string[] }
/** Rangé dans graph.projet.verif. */
export type ProjetVerif = {
  commandes: VerifCommande[]
  /** Chemin relatif → hash git des manifestes lus (package.json, pubspec.yaml, CI…) : un hash changé redemande la confirmation. */
  manifestes: Record<string, string>
  /** Confirmé par l'utilisateur, ou utilisé sans question (headless, en observateur). */
  confirme?: { le: string; par: 'utilisateur' | 'headless' }
  instables: string[]
  pieges: string[]
  bases: VerifBase[]
  /** La version de la détection qui a trouvé ces commandes (v3.17) ; absente avant : 1. */
  detection?: number
}
export type VerifEtatCommande = {
  id: string
  outil: VerifOutil
  etat: 'en_cours' | 'ok' | 'ko' | 'erreur' | 'saute'
  dureeMs: number
  nouvelles: number
  preexistantes: number
  instables: number
  /** Fichiers passés à la commande (ou tests liés). */
  fichiers: number
  /** Chemin absolu du .txt de la sortie complète. */
  sortie?: string
  note?: string
}
/** Une erreur sans numéro de ligne : la clé de comparaison avec la base (signatureKey). */
export type VerifSignature = { outil: string; fichier: string; code: string; message: string }
export type VerifStatut = 'nouvelle' | 'nouvelle?' | 'preexistante' | 'instable'
export type VerifErreur = VerifSignature & {
  ligne?: number
  col?: number
  statut: VerifStatut
  /** Première ligne de la raison d'un échec de test (attendu / reçu), hors signature : elle varie d'une exécution à l'autre. */
  detail?: string
}
/** Le résultat d'une porte : son état, ses commandes et ses erreurs (le rapport de flow le lit). */
export type VerifResultat = { etat: 'vert' | 'rouge' | 'erreur'; le: string; dureeMs: number; commandes: VerifEtatCommande[]; erreurs: VerifErreur[] }
/** Un critère d'acceptation du plan (lot 2) : C1 à C8, vérifiable. */
export type Critere = { id: string; texte: string }
/** La revue d'architecture telle que le panneau et le rapport la montrent : attendue, ou le verdict ARCHI et sa preuve ; passee = terminé sans revue, sur décision. */
export type ArchiView = { verdict: 'attente' | 'ok' | 'ko' | 'non-verifiable' | 'passee'; preuve?: string }
export type CritereVerdict = {
  id: string
  verdict: 'ok' | 'ko' | 'non-verifiable'
  preuve: string
  /** Le verdict s'appuie sur la preuve web (navigateur). */
  web?: boolean
  /** Le verdict s'appuie sur la preuve mobile (appareil). */
  mobile?: boolean
}
export type Triche = { motif: string; fichier: string; extrait?: string; bloquant: boolean }
/** Un fichier de test gelé à la fin du testeur : chemin relatif à la racine, hash git, auteur (clé de l'agent). */
export type TestGele = { p: string; h: string; par: string }
// Lot 3 : preuve à l'exécution web (docs/rd-v3/README.md §3)
/** Le serveur de dev d'un projet web (hooks/verif/web.ts, detectDevServer) : argv sans shell, port attendu, d'où il vient (« script dev », « script start »). */
export type WebServeur = { argv: string[]; port?: number; origine: string }
/** L'état de la preuve web d'un flow : refuse = « Pas cette fois » ; ferme = question restée sans réponse (dialogue fermé, ou personne à qui demander). */
export type WebEtat = 'non-demande' | 'question' | 'demarrage' | 'pret' | 'refuse' | 'ferme' | 'erreur' | 'arrete'
/** La preuve web telle que le panneau, le rapport et le journal la voient. */
export type WebView = {
  etat: WebEtat
  /** « npm run dev », telle qu'un humain la tape. */
  commande?: string
  /** L'origine du serveur accordée au vérificateur : « http://localhost:3000 ». */
  url?: string
  /** Un serveur déjà à l'écoute, réutilisé sur accord : revo-flow ne l'arrête pas. */
  existant?: boolean
  /** Chemins absolus des captures écrites, dans l'ordre (capture-1.png.txt, ou capture-1.png quand le décodage a marché). */
  captures: string[]
  /** La raison d'un refus ou d'une erreur, en une phrase. */
  note?: string
}
// Lot 4 : preuve à l'exécution mobile (docs/rd-v3/README.md §3 bis)
/** L'app mobile d'un projet (hooks/verif/mobile.ts, detectMobileApp) : framework, plateformes présentes, d'où elle vient (« pubspec.yaml (flutter) »). */
export type MobileApp = { framework: 'flutter' | 'react-native' | 'expo'; plateformes: ('android' | 'ios')[]; origine: string }
/** Un appareil du poste : téléphone branché, émulateur Android ou simulateur iOS ; connecté ou à démarrer ; capture = sait faire une capture d'écran. */
export type Appareil = {
  id: string
  nom: string
  plateforme: 'android' | 'ios'
  type: 'physique' | 'emulateur' | 'simulateur'
  etat: 'connecte' | 'eteint'
  sdk?: string
  capture?: boolean
}
/**
 * L'état de la preuve mobile d'un flow : demarrage = l'émulateur s'allume, installation = l'app se construit et s'installe ;
 * refuse = « Pas cette fois » ; ferme = question restée sans réponse (dialogue fermé, ou personne à qui demander).
 */
export type MobileEtat = 'non-demande' | 'question' | 'demarrage' | 'installation' | 'pret' | 'refuse' | 'ferme' | 'erreur' | 'arrete'
/** La preuve mobile telle que le panneau, le rapport et le journal la voient. */
export type MobileView = {
  etat: MobileEtat
  /** « Flutter », « Expo », « React Native ». */
  framework?: string
  /** L'appareil accordé : « SM A515F (téléphone branché) ». */
  appareil?: string
  /** « flutter run -d emulator-5554 », telle qu'un humain la tape. */
  commande?: string
  /** L'émulateur ou le simulateur a été démarré par revo-flow (il sera éteint en fin de flow). */
  emulateurLance?: boolean
  /** Chemins absolus des captures écrites, dans l'ordre (capture-1.png). */
  captures: string[]
  /** La raison d'un refus ou d'une erreur, en une phrase. */
  note?: string
}
/** Ce qu'une porte verte n'a pas vu (v3.14) : aveugle, ou rien à vérifier. */
export type VerifVue = 'aveugle' | 'rien'
/** Le champ verif du journal (graphe et store). */
export type VerifJournal = {
  etat: 'verifie' | 'non-verifie' | 'observe' | 'off' | 'erreur'
  tentatives: number
  /** Rouge à la première porte. */
  premierRouge: boolean
  nouvelles: number
  preexistantes: number
  dureeMs: number
  triches: number
  /** Terminé rouge sur décision de l'utilisateur. */
  accepte?: boolean
  /** Les critères d'acceptation : leur nombre, ceux jugés ok et ceux jugés ko (absent sans ko). */
  criteres?: { total: number; ok: number; ko?: number }
  /** La porte n'a pas pu juger (v3.6) : les commandes en panne, une phrase chacune (« flutter-test : délai dépassé (10 min 00) »). */
  pannes?: string[]
  /** Score CRAP à la dernière porte : fonctions au-dessus du seuil (fonctions = nouvelles + preexistantes), touchées par le flow (nouvelles) ou non (preexistantes). */
  crap?: { fonctions: number; nouvelles: number; preexistantes: number }
  /** La preuve web (v3) : son état, les captures écrites, les verdicts marqués web (web: true) et ceux parmi eux qui sont ko. */
  web?: { etat: WebEtat; captures: number; verdicts: number; ko: number }
  /** La preuve mobile (v3.1) : son état, les captures écrites, les verdicts marqués mobile et ceux parmi eux qui sont ko. */
  mobile?: { etat: MobileEtat; captures: number; verdicts: number; ko: number }
  /** La revue d'architecture (v3.2) : le verdict de l'étape ARCHI du vérificateur ; absente si elle n'a pas eu lieu. */
  archi?: 'ok' | 'ko' | 'non-verifiable' | 'passee'
  /** Porte verte qui n'a rien vu (v3.14) : aveugle (aucune commande n'a concerné un fichier du flow) ou rien (aucun fichier modifié). Absente : elle a vu. */
  vue?: VerifVue
}
/** Ce que le panneau et la bande montrent (atom `verif` de register.tsx). */
export type VerifView = {
  projet: string
  mode: VerifMode
  etat: 'off' | 'a-confirmer' | 'base' | 'attente' | 'en_cours' | 'vert' | 'rouge' | 'erreur'
  tentative: number
  max: number
  commandes: VerifEtatCommande[]
  /** Base de référence : en cours, prête, absente. */
  base: 'en_cours' | 'prete' | 'absente'
  geles: { p: string; modifie?: string }[]
  triches: Triche[]
  criteres?: { total: number; ok: number; verdicts: CritereVerdict[] }
  /** Question en attente de l'utilisateur, en une phrase. */
  enAttente?: string
  /** Chemin du .txt de la dernière sortie complète (bouton Détail). */
  detail?: string
  /** La preuve web du flow (v3). */
  web?: WebView
  /** La preuve mobile du flow (v3.1). */
  mobile?: MobileView
  /** La revue d'architecture (v3.2) : attendue, puis le verdict de l'étape ARCHI et sa preuve. */
  archi?: ArchiView
}

/**
 * Ce qui doit survivre à un rechargement du mod pendant un flow vérifié (register.tsx) : le gel des tests (qui reste fermé),
 * les critères, le compte des tentatives. La base de référence en cours, elle, est perdue (base absente, erreurs « nouvelle ? »).
 */
export type VerifFlow = {
  flowId: string
  mode: VerifMode
  commit: string
  gel: TestGele[]
  criteres: Critere[]
  blocks: number
  portes: number
  accepte?: boolean
  /** Les verdicts du vérificateur et l'état de la porte des critères (v3.6) : un critère ko bloque encore après un rechargement du mod. */
  verdicts?: CritereVerdict[]
  criteresBlocks?: number
  criteresPasses?: boolean
  /** Les relances de la porte en panne déjà demandées par l'utilisateur. */
  relancesPanne?: number
}

declare module 'claude-code' {
  interface PluginState {
    'revo-flow': {
      flow: Flow | null
      lead: Lead
      isBusy: boolean
      tokens: Tokens | null
      limits: Limit[]
      session: Tally
      entries: Entry[]
      lastTurn: LastTurn | null
      context: Context | null
      sessionCostUsd: number
      /** Le cache projet tel que les vues l'affichent : graphe, fiches, gains du flow et cumulés. */
      cacheStats: CacheStats | null
      /** Ce que le cache a servi et ce qui a été lu pendant le flow courant. */
      flowCache: FlowCache | null
      /** La section « Cache » du panneau est dépliée. */
      cacheOpen: boolean
      /** La vérification du flow courant (v2) telle que le panneau et la bande l'affichent ; null hors flow. */
      verif: VerifView | null
      /** L'état de la porte du flow courant qui survit à un rechargement du mod (gel, critères, tentatives). */
      verifFlow: VerifFlow | null
      /** Les papercuts (v3.7) : signalés pendant le flow courant, et connus du projet ; null avant le premier flow ou avec l'option à off. */
      papercuts: { flow: number; projet: number } | null
    }
  }
}
