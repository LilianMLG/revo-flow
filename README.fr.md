# revo-flow

[English version](README.md) (résumé) · cette page est la documentation complète, en français.

Mod Claude Code qui orchestre une demande avec une équipe de sous-agents, et montre l'avancement de chacun.

![Un flow revo-flow avec preuve mobile : plan, agents, porte de vérification, le vérificateur lance l'app sur un téléphone, lit l'écran et touche, verdict](docs/demo-preuve-mobile.gif)

*Un flow complet de la v3.1 avec preuve mobile sur une app de démo, rejoué avec les dessins du panneau : plan, agents, porte, le vérificateur lance l'app sur le téléphone, lit le total, touche « Valider », verdict. La preuve web dans Chrome : [docs/demo-preuve-web.gif](docs/demo-preuve-web.gif).*

## Installation

**Claude Code 2.1.349 ou plus est conseillé** (`claude update`). revo-flow se charge aussi sur les précédentes (essayé de 2.1.345 à 2.1.347), mais elles ont des défauts qui gênent un flow : avant 2.1.349, un sous-agent peut perdre une très longue consigne et ne peut pas arrêter les agents de fond qu'il a lancés ; avant 2.1.348, un commit lent dont le hook échoue peut effacer les modifications suivantes de Claude. Sur une version plus ancienne, un toast le rappelle une fois par session au lancement d'un flow, et `/revo-flow doctor` l'affiche (v3.18).

Rien à télécharger : Claude Code récupère le dépôt tout seul depuis GitHub. Deux façons, au choix.

**Depuis une session Claude Code en terminal :**

```
/plugin install revo-flow --marketplace LilianMLG/revo-flow
```

Réponds `y` pour ajouter le marketplace, puis Entrée pour la portée **user**. Le mod est actif tout de suite.

**Depuis n'importe quel terminal (PowerShell, bash…), sans ouvrir Claude :**

```
claude plugin marketplace add LilianMLG/revo-flow
claude plugin install revo-flow@revo-flow
```

Dans les deux cas, le mod est ensuite chargé dans chaque nouvelle session, en terminal comme dans l'app desktop.

**Mise à jour automatique (recommandé) :** dans Claude Code, `/plugin` → **Marketplaces** → **revo-flow** → **Enable auto-update**. Au lancement de chaque session, Claude Code récupère alors la dernière version publiée du mod, sans commande à taper ; **Disable auto-update** au même endroit l'arrête. Les marketplaces tiers sont désactivés par défaut, d'où ce réglage à faire une fois.

Une nouvelle version n'est détectée que si `version` change dans `.claude-plugin/plugin.json` : chaque modification publiée sur `main` monte ce numéro. Si l'option n'apparaît pas, c'est que les mises à jour automatiques de Claude Code sont coupées sur ce poste (`DISABLE_AUTOUPDATER`) ; `FORCE_AUTOUPDATE_PLUGINS=1` les rétablit pour les plugins seuls.

**Mise à jour à la main :**

```
claude plugin marketplace update revo-flow
claude plugin update revo-flow@revo-flow
```

## Utilisation

```
/revo-flow <ta demande>
```

1. **Analyse** : le modèle de la session lit la demande et les specs. Le panneau affiche « En attente du plan d'exécution ». Pour une lecture large, il peut lancer un **éclaireur** Explore (lecture seule) : revo-flow demande d'abord **Autoriser** ou **Refuser** ; son coût compte pour l'orchestrateur. Tout autre agent est refusé avant le plan. Quand un point de la demande change le plan et que ni elle ni le code ne le tranchent, la consigne lui fait poser 1 à 3 questions avant le plan.
2. **Plan** : il décide combien de sous-agents il faut (1 à 6), le modèle (Haiku 5.5, Sonnet 5.6 ou Opus 5.6 depuis la v3.20) et l'effort de chacun, et la liste des tâches de chacun. Il peut **ordonner** les agents et borner leur périmètre (voir « Plan ordonné et périmètre »).
   Effort `low` pour les tâches annexes (v3.11) : le rerank du cache (Haiku) part avec l'effort `low`, et l'orchestrateur le demande aussi pour l'éclaireur Explore et les agents de pure recherche de fichiers ou de résumé.
3. **Validation** : le plan s'affiche (agents, modèles, efforts, nombre de tâches) et attend **Lancer** ou **Annuler**, dans le dialogue ou avec les boutons du panneau. Le dialogue montre le plan complet en markdown dans un aperçu à côté des deux choix : chaque agent, son rôle, la raison de son modèle et ses tâches numérotées, avec l'estimation du coût et le plafond (voir « Budget »). Là où l'aperçu n'est pas affiché (l'IDE Orca refuse une question qui en porte), la même question est reposée sans aperçu : le plan reste lisible dans `plan.md`. Le même plan est écrit dans `~/.claude/revo-flow/plans/<titre>.md`, que le bouton **plan.md** du panneau ouvre dans l'application par défaut. Aucun agent ne part avant. Annuler, ou fermer le dialogue (Échap), renvoie l'orchestrateur à la planification.
4. **Exécution** : les agents sont lancés. revo-flow ajoute au prompt de chacun sa liste de tâches (celles déjà faites cochées ✓ quand il est relancé), la façon de les signaler (un appel `step` au début de chaque tâche) et, avec le cache, l'extrait de la fiche servie qui le concerne. Chacun a sa barre de progression, de sa couleur, avec « n/total » et la tâche en cours. Un agent qui dépend du travail d'un autre signale une **attente** (« Attend « Y » » dans le panneau, ni fini ni en échec) et termine son tour ; quand Y a fini, revo-flow demande à l'orchestrateur de le reprendre avec `SendMessage` (il garde tout son contexte et revo-flow le suit de nouveau) ou de le relancer avec l'outil Agent, pour ses tâches restantes. Si Y a échoué, n'est pas du plan ou l'attend lui-même, l'orchestrateur est prévenu et décide. Quand un agent finit, l'orchestrateur est prévenu des agents devenus prêts. Un agent lancé avant la fin d'un agent dont il dépend est refusé, avec le nom de l'agent attendu. Un Agent lancé hors du plan n'est pas suivi. Un agent qui a rendu son rapport mais que Claude Code garde en `waiting` (un travail de fond à lui) compte comme fini, et reprend sa barre s'il se réveille.
5. **Fin** : l'orchestrateur vérifie le tout et fait la synthèse. Une notification donne la durée, le coût et le nombre de fichiers, et le flow entre au journal (`/revo-flow historique`).

Pendant le flow, les durées et « inactif depuis » avancent seuls, un agent sans aucune requête depuis 3 min est signalé une fois (toast et notification), et une ligne d'état sous le prompt résume `revo-flow · titre · 62 % · 3 actifs · 0,41 €`.

Sans `/revo-flow`, le mod ne fait rien, sauf la **garde anti-merge** (voir plus bas), active dans toute session : pas même un outil déclaré (`plan`, `step` et `cache` arrivent au premier flow ou `cache build`). Un nouveau `/revo-flow` pendant un flow pas fini demande **Remplacer** ou **Garder le flow en cours**.

| Commande | Effet |
| --- | --- |
| `/revo-flow <demande>` | lance un flow |
| `/revo-flow statut` | où en est chaque agent |
| `/revo-flow panneau` | affiche ou masque le panneau latéral |
| `/revo-flow historique [n]` | les n derniers flows (10 par défaut) : date, durée, coût, agents, échecs et relances, puis par modèle le coût moyen d'un agent, son taux d'échec et ses relances |
| `/revo-flow stop` | arrête vraiment : les agents en cours (TaskStop) et le tour de l'orchestrateur, après confirmation (Échap : rien ne change), puis retire la barre et le panneau |
| `/revo-flow doctor` | ce que le mod a trouvé sur le projet courant : stack, commandes de vérification, base de référence, cache, agents installés, porte de fin (v3.10 : la ligne « Porte de fin » quand un plugin géré a sauté le hook Stop), preuve à l'exécution (ligne `Web` : commande et port détectés, d'où ils viennent, outils, état de `REVO_WEB_LOGIN` ; ou « aucun serveur de dev détecté (pas de script dev) : pas de preuve web » ; ou « preuve web désactivée (option web) » ; sur une app mobile, ligne `Mobile` à la place : framework, plateformes, appareils vus (téléphone branché, émulateur, simulateur) ; c'est la seule commande qui liste les appareils), Code Mode (actif ou non), rubrique `Coffre` (« désactivé » sans coffre ; sinon une ligne par coffre, `Cerveau : 412 notes`, « pas encore indexé » tant que l'index n'est pas chargé ou « illisible (raison) », puis `exclus : … · écriture dans Cerveau/revo-flow/Flows` ou « lecture seule » ; aucune lecture du coffre), pièges ; lecture seule, rien n'est lancé ni modifié |
| `/revo-flow papercuts [clear]` | les papercuts signalés par les agents sur le projet courant (v3.7) ; `clear` les efface après confirmation |
| `/revo-flow bilan [n]` | les n derniers flows du projet courant (30 par défaut) : solides, fragiles ou rouges, ce qui a cloché, les échecs qui reviennent et le score par version de revo-flow (v3.13) |
| `/revo-flow gout [clear]` | le goût de l'utilisateur, tiré de ses refus, global et pour le projet courant (v3.13) ; `clear` l'efface après confirmation |
| `/revo-flow steward` | écrit `.claude/skills/steward/SKILL.md`, les règles maison des PR lues par le suivi de `/ship` et `/steward` (Mac, Linux) et par PR Steward dans le cloud : papercuts du projet vus au moins 2 fois (avec leur contournement ou correctif), commandes de vérification confirmées à lancer avant de pousser, tests instables, pièges ; le bloc généré est entre deux marqueurs, le reste du fichier (tes propres règles) est gardé ; écrit après confirmation, jamais commité (à toi de le faire) |
| `/revo-flow version` | la version du mod |
| `/revo-flow cache` | le graphe du projet courant : panneau (section « Cache » dépliée) et texte dans le terminal |
| `/revo-flow cache <projet>` | le graphe de n'importe quel projet de `Documents/Front` ou `Documents/Back` (`reservation-tool`, `back/graphql`) |
| `/revo-flow cache build [feature \| --top N \| --tout]` | sans argument : reconstruit la couche mécanique et liste les features candidates avec leur coût ; avec : lance un sous-agent en arrière-plan qui écrit la fiche, après confirmation du coût (`--tout` déconseillé) |
| `/revo-flow cache clear [feature]` | supprime le graphe du projet, ou une seule fiche, après confirmation |
| `/revo-flow cache <mot-clé>` | cherche dans le graphe (3 mots au plus) ; alias sans ambiguïté : `/revo-flow graphe …` |

**Boutons du panneau** : **Lancer** / **Annuler** / **plan.md** (validation du plan), **Arrêter** sur chaque agent en cours et **Tout arrêter**, après confirmation avec le coût déjà dépensé (un flow arrêté finit « arrêté », sans relance ni fiche apprise), et **Relancer** sur un agent en échec ou en attente (« Attend « Y » ») : il repart de ses tâches non terminées et l'orchestrateur le relance. Un agent en attente est aussi relancé tout seul dès que l'agent qu'il attend a fini. Le panneau s'adapte aussi au mobile.

**Tokens et contexte** : en terminal, la ligne de fin de tour (« Baked for… ») devient `⏱ durée · tokens in · out · cache API · coût · modèle` (et `cache n hits ≈ -18k` quand le cache projet a servi). La barre au-dessus du prompt ajoute une 2e ligne avec le dernier prompt et `ctx n %`, et le panneau a une jauge de contexte. Après une compaction, le rôle d'orchestrateur et l'état des agents sont réinjectés.

### Plan ordonné et périmètre (v3.6)

Chaque agent du plan peut porter deux champs facultatifs.

- **`apres`** : les agents à attendre. Un agent lancé avant la fin d'une dépendance est refusé avec le nom de l'agent attendu. Le vérificateur passe implicitement après tous les autres.
- **`fichiers`** : les chemins ou motifs (relatifs à la racine, `dossier/` vaut `dossier/**`) que l'agent prévoit de modifier, 20 au plus par agent. Un fichier modifié hors de ce périmètre donne un toast et une section « Périmètre » dans le rapport ; sans `fichiers`, rien n'est contrôlé.
- **Plan refusé** : sur un cycle d'`apres`, un nom inconnu, ou deux agents non ordonnés qui déclarent le même fichier. L'orchestrateur corrige et rappelle l'outil `plan`.

### Images jointes (v3.18)

Une capture ou une maquette collée avec ta demande n'était vue que par l'orchestrateur : les sous-agents n'en avaient que sa description. Ils reçoivent maintenant le chemin de chaque image dans leur prompt, et ouvrent celles qui concernent leur mission.

- **Avec `/revo-flow <demande>`** : les images de la demande sont retrouvées à la pose du plan, et chaque agent du plan les reçoit, vérificateur compris.
- **Pendant un flow** : une image envoyée dans un message est gardée pour les agents qui restent à lancer. L'orchestrateur reçoit aussi son chemin, pour le transmettre à un agent déjà au travail si elle le concerne.
- **Où elles vont** : une copie dans le dossier de la session (`~/.claude/projects/<projet>/<session>/tool-results/`), là où Claude Code range déjà les siennes. Rien n'est écrit dans le dépôt, ni dans le rapport ou le coffre. Les 10 dernières images d'un flow sont gardées.
- **Pourquoi pas le champ `attachments` de `UserPromptSubmit`** (Claude Code 2.1.348) : essayé sur 2.1.349, il est absent quand l'image accompagne une commande, donc `/revo-flow`, et un plugin géré peut sauter ce hook. revo-flow lit donc le chemin que Claude Code note dans la transcription pour la demande, et les octets de l'image (`prompt.submit`) pour les messages suivants.
- Les PDF joints ne sont pas transmis ; une image citée par son chemin dans la demande reste à citer dans le prompt de l'agent, comme avant.

### Budget (v3.6)

Un flow a un plafond de coût, posé à la validation du plan.

- **Estimation** : somme du coût moyen de l'orchestrateur et de chaque agent du plan, d'après l'historique des flows (moyenne par modèle, affinée par effort quand il y a assez d'agents de même effort ; au moins 3 agents), sinon des valeurs par défaut par modèle et effort. Le dialogue du plan la montre : « Estimation ≈ 0,90 € (historique : 11 flows) · plafond 1,80 € ».
- **Plafond** : option `budget`. `auto` (défaut) = 2 × l'estimation, 2 € au moins ; un nombre en euros (`15`, `12,5`) ; `off` ou `0` : aucun plafond.
- **Alerte** à 80 % du plafond (toast), **question** à 100 % : **Arrêter** (comme **Tout arrêter**, le flow est journalisé « arrêté (budget) » et son rapport est écrit), **+50 %** (le plafond est relevé) ou **Laisser finir** (plus de plafond). Sans personne à qui demander (`claude -p`) : arrêt. Dialogue fermé : laisser finir.
- **Affichage** : la bande montre `0,41 € / 1,80 €` ; la ligne **Budget** du rapport donne l'estimé, le plafond, le réel et « plafond atteint » ; le journal garde les trois pour calibrer.
- **Limite** : le coût est une estimation côté client, calculée avec les tarifs publics des modèles ; ce n'est pas la facture.

## Reprise après redémarrage

Pendant un flow, revo-flow garde un instantané de son état (plan, tâches faites, agents) dans le store du plugin. Si Claude Code est fermé ou redémarre en plein flow, la session suivante propose :

- **Reprendre** : les agents sont relancés sur leurs tâches restantes (celles déjà faites restent cochées) ;
- **Abandonner** : le flow est journalisé comme arrêté (`/revo-flow historique`).

Le contexte des agents n'est pas restauré : un agent repris repart de sa liste de tâches et de l'extrait de fiche du cache, pas de sa conversation d'avant.

L'instantané (`flow:<id>` dans le store du plugin) est réécrit à chaque changement du flow et effacé quand le flow finit, est arrêté ou remplacé. Seul l'instantané du même projet est proposé ; sans personne à qui demander (`claude -p`), le flow est abandonné sans question ; dialogue fermé, il attend le prochain démarrage.

## Rapport de flow

En fin de flow, revo-flow écrit un rapport markdown dans `~/.claude/revo-flow/rapports/<titre>.md`, à côté du plan. Le bouton **rapport.md** du panneau l'ouvre dans l'application par défaut. Une section **En clair** ouvre le rapport (trois lignes : **Changé**, **Vérifié**, **Non vérifié**), puis six sections :

1. la demande et le plan (agents, modèles, efforts, tâches faites), puis, pour chaque sous-agent, le modèle et l'effort qu'il a réellement employés (v3.10), avec une ligne « ⚠ écart » quand ils diffèrent du plan ;
2. les fichiers modifiés, calculés par git (v3.11) : `git status` est comparé au départ relevé par la porte. Les fichiers marqués par un outil et que git voit changés sont groupés par agent ; ceux que git voit changés sans outil (commande ou formateur, suppression, renommage) forment le groupe « hors outils (commande ou formateur) » ; un fichier revenu identique au départ est écarté et compté. « En clair » compte la liste git (« dont N hors outils »). Un commit fait pendant le flow compte (git log depuis le commit de départ, sans merge ni commit plus ancien que le flow : un pull n'en fait pas partie) ; un fichier marqué que git ne suit pas (ignoré) reste listé ; un projet dans un sous-dossier du dépôt est comparé avec ses propres chemins. Sans git ou sans racine, le rapport garde la liste des outils avec la mention « liste des outils : git indisponible » ; sans porte, ou après un rechargement du mod pendant le flow (départ perdu), avec « liste des outils : départ inconnu ». Un fichier hors du dépôt n'est pas listé, le rapport en donne le nombre. Puis, s'il y en a, une section « Périmètre » : les fichiers qu'un agent a touchés hors de ce que le plan lui avait donné ;
3. le verdict de la porte : commandes lancées, durée, erreurs nouvelles, exceptions accordées ;
4. les critères et le verdict du vérificateur, avec la preuve de chacun ; une preuve web y est liée (« Preuve web : serveur « npm run dev » sur http://localhost:3000, 2 captures : … », chemins des `capture-n.png`) ;
5. le score CRAP des fonctions modifiées ;
6. durée, coût, tokens évités par le cache, et la ligne **Budget** (estimé, plafond, réel).

Il peut servir de description de MR.

Si un garde-fou a signalé ou refusé un appel pendant le flow (v3.10), une section **« ## Garde-fous »** suit « Périmètre » : une ligne par déclenchement (famille, signalé ou refusé, motif, agent). Sans déclenchement, pas de section.

Avec un coffre Obsidian (v3.9), le rapport ajoute une section **« ## Coffre »** : les **notes servies** (leur nombre et leurs noms : brief, extraits des agents, `lire`), les **tokens injectés** et la **note de flow**, avec un lien vers le fichier écrit (« filet » précisé quand l'orchestrateur n'a pas appelé `noter`) ou, si elle n'est pas écrite, la raison : coffre en lecture seule, coffre illisible, flow arrêté ou écriture ratée (avec son message). Sans coffre, la section est absente. Le journal (`/revo-flow historique`) garde `coffre: { servies, injecte, ecrite }`, `ecrite` à `null` sans note.

## Cache projet

revo-flow garde pour chaque projet un **graphe de connaissances** dans `~/.claude/revo-flow/graphs/<front-projet>.json`, hors des dépôts.

- **Couche mécanique**, sans LLM : fichiers, imports (alias, auto-imports Nuxt 3, Vuex par chaîne, balises de composants ; en Dart, `package:<projet>/` et relatifs, avec la stack lue dans `pubspec.yaml` ; stack aussi lue dans `package.json`, `.claude-plugin/plugin.json`, `tsconfig.json`, `pyproject.toml`, `requirements.txt`, `go.mod`, `Cargo.toml`), un **résumé d'une ligne par fichier** (1re phrase du commentaire de tête ou titre d'un .md, sans LLM), routes, stores, opérations GraphQL et endpoints (jamais tirés des fichiers de test), tests et docs. Reconstruite en 1 à 2 s, vérifiée par hash git à chaque usage ; un graphe d'un format plus ancien est reconstruit tout seul, fiches gardées.
- **Fiches de feature**, écrites par un modèle : résumé, flux, points d'entrée, fichiers et rôles, pièges, confiance. Apprises par l'orchestrateur **à la fin de chaque flow** (≈ 0,02 €), ou construites à la demande par `cache build` (≈ 0,20 €). Une fiche périmée n'est jamais supprimée : elle signale les fichiers modifiés depuis, et masque son flux au-delà de 50 % de changements. Une nouvelle fiche sans aucun fichier connu est refusée ; les fichiers ajoutés en fin de flow sans relecture comptent « à vérifier ».
- **Fiche auto de fin de flow** (quand personne n'a appelé `apprendre`) : ses fichiers rejoignent la fiche existante qui en partage le plus (au moins 2 et 30 %), sinon ils forment un **brouillon** : hors brief, hors correspondance et hors rappel après compaction, supprimé après 10 flows sans usage, promu en vraie fiche par un `apprendre`. La notification de fin dit « fiche auto « x » (rattachée) » ou « brouillon « x » ».

**Au lancement de `/revo-flow <demande>`** : si une fiche correspond à la demande, un dialogue propose **Utiliser** ou **Ignorer** (sous `claude -p`, elle est utilisée ; dialogue fermé : ignorée). Quand la recherche hésite (zone grise : aucune fiche ne ressort nettement, mais certaines touchent la demande), **Haiku tranche** entre les 25 meilleures fiches (id, titre, alias ; ≈ 1k tokens, 5 s au plus) : sa réponse passe par la même question, marquée « proposée par Haiku » ; « aucune », un échec ou un délai dépassé : pas de fiche. La confiance affichée **décroît** quand le code autour a bougé : −10 % par tranche de 20 commits sur les fichiers voisins de la fiche (hors fiche) depuis son apprentissage, −5 % par mois au-delà d'un mois, jamais sous 0,3 par ce seul effet. Un brief d'au plus 1 200 tokens est alors injecté à l'orchestrateur. Le brief est une carte, pas la vérité : l'orchestrateur vérifie dans le code ce qu'il modifie. Sans fiche, le brief garde la liste des features connues et ajoute une **carte à froid** (≈ 700 tokens au plus) : les fichiers probables pour la demande, classés par pertinence (nom, exports, résumé, mots-clés des commentaires, avec quelques mots français traduits vers ceux du code) puis par centralité (PageRank sur les imports, personnalisé par la demande), chacun avec son résumé d'une ligne. Rien ne ressort : les fichiers les plus centraux.

**Côté agents** : quand une fiche est servie, revo-flow ajoute au prompt de chaque sous-agent un **extrait** d'au plus 600 tokens : les fichiers de la fiche que sa mission cite (sinon les fichiers d'entrée, cœur et données), marqués ⚠ s'ils ont changé depuis l'apprentissage, leurs pièges et le résumé. Ces fichiers sont comptés comme servis à cet agent (sa couleur dans le panneau). L'orchestrateur n'ajoute que ce qui manque (pièges transverses, décisions). Chaque agent a aussi l'outil ci-dessous, avec la consigne de chercher dans le cache avant d'explorer quand le projet a des fiches (sinon seulement `voisins`).

**Fiche périmée** : elle n'est pas seulement signalée, elle se vérifie. L'agent voit ce qui a changé (`diff`), relit ce qu'il faut, puis `rafraichir` si la fiche reste juste pour ces fichiers (leurs hash sont remis à jour, la fiche redevient fraîche quand plus rien n'est périmé), ou `apprendre` avec `corrections` si elle est fausse.

**Outil `mcp__revo-flow__cache`**, pour l'orchestrateur et les agents :

| Action | Effet |
| --- | --- |
| `chercher` | mots-clés → features et fichiers pertinents, une ligne chacun |
| `feature` | la fiche d'une feature, avec sa fraîcheur |
| `voisins` | ce qu'un fichier utilise et qui l'utilise : à essayer avant un grep « qui utilise X » |
| `diff` | ce qui a changé depuis l'apprentissage : `feature` → ses fichiers modifiés (5 au plus), `chemin` → ce fichier seul (≤ 2 500 tokens) |
| `rafraichir` | `feature` et `fichiers` relus, toujours conformes : leurs hash sont remis à jour, sans toucher au résumé, au flux ni aux pièges |
| `apprendre` | enregistre ou complète une fiche (chemins inconnus rejetés ; un champ absent garde sa valeur) |
| `oublier` | supprime une fiche |
| `candidates` | les features repérées dans les commits, sans fiche, avec leur coût de construction |

**Panneau et bande** : section « Cache » pliable avec les nœuds servis (● couleur de l'agent), frais (○) et périmés (⚠), la mesure, les tokens évités et le coût de construction ; la bande ajoute `cache : 12 nœuds · 3 utilisés · ≈ 18k tokens évités`. Les tokens évités sont une estimation prudente (« ≈ ») : un fichier de fiche servi frais et non relu ne compte que s'il est cœur, entrée ou données, ou s'il a été lu dans un flow antérieur de la même fiche ; un fichier seulement listé par `chercher` ou `voisins` compte pour un quart de sa taille (un dixième au second saut) ; le tout moins ce que le cache a injecté.

**Mesure** : chaque flow terminé (pas un flow arrêté) entre au **journal** du graphe (200 derniers), cache activé ou non : tokens lus par Read (≈ 9 tokens par ligne d'une lecture partielle) et par une lecture Bash d'un seul fichier (`cat`, `sed -n`, `head`, `tail` ; les autres commandes Bash ne comptent pas), sorties de Grep et Glob, tokens injectés et évités. La section « Cache » en tire une ligne `Lus par flow : sans cache 12k (4) · sans fiche 9k (6) · avec fiche 5k (3)`, et la feature qui gagne le plus entre ses flows d'avant sa fiche et ceux où elle a été servie (même feature : bien moins de variance). Pour remplir la colonne « sans cache », désactive l'option `cache` sur quelques flows ; le graphe doit déjà exister (il n'est pas construit pour mesurer). Un fichier modifié par un agent fait revérifier le graphe au prochain appel, sans attendre 30 s.

## Coffre Obsidian (v3.9)

Le cache dit ce que fait le **code** ; le coffre garde ce que le code ne dit pas : l'**humain** et les **décisions** (pourquoi ce choix, ce qui a été écarté, les conventions, les pièges déjà payés). revo-flow peut lire ton coffre Obsidian au lancement d'un flow, et y laisser une note à la fin.

**Facultatif.** Le réglage `coffre` est vide par défaut. Sans coffre, revo-flow se comporte exactement comme en 3.8.0 : le contexte de `/revo-flow`, le prompt des agents et les outils sont les mêmes, rien n'est lu, rien n'est écrit, aucun toast.

### Ce qui est lu

- **Brief de l'orchestrateur** : un bloc « Coffre » d'au plus 800 tokens, ajouté au contexte de `/revo-flow` après le brief du cache et avant les papercuts. Par coffre, un en-tête et les premières lignes de ses notes de conventions (`_conventions`, `conventions`, `guide`), puis les 6 notes qui ressortent pour la demande (une ligne chacune ; le premier paragraphe des deux meilleures). Rien ne ressort : une seule ligne, qui rappelle l'outil. Le brief est une carte : l'orchestrateur creuse avec l'outil.
- **Extrait par agent** : à la fin du prompt de chaque sous-agent, 300 tokens au plus : les 3 notes au plus dont sa mission (prompt et titres de tâches) cite un mot, une ligne chacune. Aucune note ne correspond : rien n'est ajouté.
- **Outil `mcp__revo-flow__coffre`**, déclaré seulement quand un coffre est réglé :

| Action | Effet |
| --- | --- |
| `chercher` | `requete` (mots-clés) → 10 notes au plus, une ligne chacune : nom, chemin, résumé, raison. Pour tous les agents |
| `lire` | `note` (nom, alias ou chemin relatif au coffre) → la note relue sur le disque, par parties de 2 000 tokens (`partie` pour la suite) ; la partie 1 porte le frontmatter, les liens et les rétroliens. Pour tous les agents |
| `noter` | **orchestrateur seul**, pendant un flow, avant de conclure : `resume`, `fait`, `decisions`, `pieges`, `liens`. Rien n'est écrit tout de suite : la note l'est après la porte. Un nouvel appel remplace le précédent. Refusé à un sous-agent, en lecture seule et hors flow |

La recherche pèse le nom (×4), les alias (×3), les tags (×2), les titres (×1,5) et le corps, double les notes du projet courant et fait remonter les notes liées aux meilleures. Les hubs (« Accueil », type `hub`, 8 rétroliens ou plus) et les notes de conventions ne sont pas servis comme résultats. Une note marquée `revo-flow: toujours` dans son frontmatter est toujours servie. L'index reste en mémoire tant que le coffre n'a pas changé ; il porte 3 000 notes au plus (256 Kio par note) et le parcours est coupé au bout de 2 s : l'index est alors partiel.

### Ce qui est écrit

Une note par flow, **après la porte**, dans `<coffre>/<coffreDossier>/AAAA-MM-JJ <titre>.md` (premier coffre ; `revo-flow/Flows` par défaut). Le nom est unique : un nom déjà pris, dans l'index comme sur le disque, reçoit un suffixe « (2) », « (3) »… ; revo-flow n'écrase jamais une note.

- **Frontmatter** : type `flow`, tags, date, projet, branche, verdict de la porte, coût, notes lues.
- **« Constaté par revo-flow »** : ce que revo-flow a lui-même mesuré : verdict de la porte, critères, durée, coût, notes du coffre servies, chemin du rapport de flow, fichiers modifiés, papercuts signalés.
- **« Déclaré par l'orchestrateur, non vérifié »** : résumé, fait, décisions, pièges de `noter`, présentés comme non vérifiés. Les deux parties ne se mélangent jamais.
- **« Liens »** : le projet, les notes du coffre utilisées, les fiches du cache touchées, le hub. Un lien qui ne se résout pas dans le coffre devient du texte.
- **Hub « Flows revo-flow »** : créé dans le même dossier au premier flow, puis une ligne `- [[note]] · verdict` ajoutée en tête de liste. C'est le seul fichier existant que revo-flow modifie.
- **Filet** : l'orchestrateur n'a pas appelé `noter` : la note s'écrit quand même, avec le seul « Constaté par revo-flow » et le tag `flow/auto`.
- **Rien** pour un flow arrêté, ni en lecture seule (`coffreEcriture` à non), ni sans coffre.

### Confidentialité

- **Rien ne sort de la machine par revo-flow** : il lit et écrit des fichiers locaux, sans réseau. Mais ce qui est **injecté** (brief, extrait, réponses de l'outil) part au modèle comme un fichier lu : mets en dossier exclu ce que tu ne veux pas lui montrer.
- **Ce qui n'est jamais lu** : `.obsidian`, `.trash`, `.git` et `node_modules` à toute profondeur, le dossier des modèles d'Obsidian, les dossiers (ou notes) du réglage `coffreExclus`, toute note taguée `prive` (ou `prive/…`) et toute note dont le frontmatter dit `revo-flow: non`. Une note exclue demandée à `lire` répond qu'elle est exclue par les réglages.
- **Secrets masqués à la lecture et à l'écriture** : clés (Anthropic, Supabase, AWS, GitHub), JWT, blocs de clé privée, URL postgres, identifiants d'URL, `password`, `token`, `secret`, `api_key` suivis de leur valeur, adresses e-mail : chaque secret devient « [masqué] ». Tout ce qui est servi au modèle et tout ce qui est écrit dans une note ou dans le hub passe par ce masque.
- Sont refusés comme coffre : le dossier personnel, la racine d'un disque et un chemin non absolu (le parcours lirait tout).

### Coffre absent ou illisible

Un chemin introuvable, qui n'est pas un dossier ou dont l'accès est refusé n'arrête jamais un flow : **un toast par session** (« coffre introuvable… ») et le flow continue sans coffre ; l'outil répond « coffre indisponible ». Une note de flow qui ne peut pas s'écrire donne de même un seul toast d'écriture. L'erreur est gardée pour `/revo-flow doctor`.

### L'activer

Dans `/config`, règle `coffre` avec le chemin du coffre : `~/Obsidian/Cerveau`. Plusieurs coffres : chemins séparés par « ; » (`~/Obsidian/Cerveau ; ~/Obsidian/Veille`), « ~ » est accepté. Les autres réglages (`coffreEcriture`, `coffreDossier`, `coffreExclus`) sont dans le tableau des options.

### Vérificateur qui voit, porte honnête (v3.14)

- **Variantes ciblées** : le Bash du vérificateur reste en lecture seule, mais ne s'arrête plus aux commandes confirmées mot pour mot. Une variante passe : même programme et même sous-commande (les mots confirmés avant `{fichiers}`, sinon les 2 premiers, 3 pour `npx`), puis des chemins du dépôt ou des options sans effet. Seulement pour le lint, le typage et les tests : le format et la génération écrivent.
- **Options refusées** : celles qui écrivent ou trichent (`--fix`, `--write`, `--apply`, `-u`, `--update`, `--update-goldens`, `--updateSnapshot`, `--watch`, `-o`, `--output`, `--coverage…`, `--reporter-outfile`…). Une option de garde de la commande confirmée (`--noEmit`, `--run`, `--output=none`, `--check`) doit rester : sans elle, `tsc` écrit ses `.js` et `vitest` surveille.
- **Nouveaux lecteurs** : `rg` (sans `--pre`), `find` (sans `-exec`, `-ok`, `-delete`, `-fprint`), `jq`, `diff`, `cmp`, `stat`, `file`, `sort` (sans `-o`), `uniq`, `cut`, `tr`, `plutil -lint` ou `-p`, `git rev-parse`, `git branch` (en lecture), `git worktree list`, et `gh` en lecture (`pr view|list|diff|checks`, `issue view|list`, `run view|list`, `gh api` en GET, sans champ).
- **Toujours refusés** : enchaînements, redirections et substitutions, sauf `cd "<worktree du flow>" && <commande permise>` depuis la v3.16.1 (voir « Lancement mobile et worktree voisin »). Le refus guide : il liste les commandes confirmées du flow, dit ce que vaut `{fichiers}` et rappelle la variante ciblée.
- **Deno par Docker (v3.16.2)** : un projet dont Deno tourne par l'image officielle, faute de Deno installé (Edge Functions Supabase de router_app), voyait le vérificateur refuser `docker run` : ses critères sur ces fonctions finissaient « non vérifiables ». Le vérificateur peut maintenant lancer `docker run --rm -v "$PWD:/repo:ro" -w /repo denoland/deno:<version> deno test|check|lint|fmt --check …`, sans commande confirmée, aux conditions suivantes : image `denoland/deno` seulement, `--rm`, chaque montage `-v` du dépôt en lecture seule (`:ro`), options de docker limitées à `-v`, `-w`, `-e`, `--env-file` (du dépôt), `-i`, `-t`, `--init`, `--network none|bridge|default`, `--platform`, `--pull missing|never` et `--entrypoint deno`, et pas d'option deno qui écrit ou ouvre les droits (`-A`, `--allow-all`, `--allow-write`, `--allow-run`, `--fix`, `--watch`, `--coverage`…). Rien ne peut donc écrire hors du conteneur. La forme de la CI sans `:ro` est refusée, et le refus donne la bonne. Écrire `deno` après l'image : sinon le script d'entrée de l'image ne connaît pas `check` (exit 127).
- **Deno à la porte (v3.17)** : la porte détecte maintenant Deno dans la CI, en natif (`deno test`) comme par l'image officielle (`docker run --rm -v "$PWD:/repo" -w /repo denoland/deno:2.9.6 test …`, même écrite sur plusieurs lignes finies par `\`). Elle lit aussi les workflows GitHub, qu'elle ne voyait pas avant : le dossier `.github/workflows` est caché, donc absent du graphe, et la porte comme le doctor le listent maintenant sur le disque.
  - **Commandes** : `deno test` (tests), `deno check` (typage), `deno lint` (lint) et `deno fmt --check` (format), sur tout le projet. Elles ne se lancent que si le flow touche un fichier de leurs dossiers : un flow qui ne touche que du Dart ne lance pas Deno, un flow qui touche `supabase/functions/` le lance une fois.
  - **Lecture seule** : par Docker, le dépôt est monté en lecture seule (`<racine>:/repo:ro`, `--rm`, `NO_COLOR=1`), et un piège rappelle que Docker doit tourner pendant la porte. Les options qui écrivent (`--fix`, `--watch`, `--coverage`, `--allow-write`, `--allow-run`) sont écartées, et `-A` devient les droits en lecture (`--allow-read`, `--allow-env`, `--allow-net`, `--allow-sys`, `--allow-import`).
  - **Lecture des sorties** : un test rouge donne son fichier et son nom, avec la ligne `error:` en détail. `deno check` donne `TS2322` et son message, le lint sa règle, `fmt --check` chaque fichier à reformater. Les chemins du conteneur (`/repo/…`, `file:///repo/…`) sont ramenés au dépôt.
  - **Projets déjà confirmés** : revo-flow note la version de sa détection. Les workflows qui apparaissent ainsi parmi les manifestes ne relancent pas toute la question. Un projet confirmé avant la v3.17 est redétecté une fois, et la question ne revient que si des commandes Deno apparaissent, sous la forme « Nouveau depuis ta dernière confirmation : deno check (Docker), deno test (Docker) ». Une commande que tu avais retirée ne revient pas.
  - **Vérificateur** : il voit ces commandes avec `"$PWD"`, une forme que son filtre accepte. Une commande de conteneur confirmée n'ouvre aucune variante : une autre image ou un montage en écriture restent refusés.
- **Porte aveugle** : si aucune commande n'a concerné un fichier du flow, la porte dit « non vérifié : porte aveugle » au lieu de « vérifié ✓ », sans bloquer la fin du flow. Un flow sans fichier modifié dit « rien à vérifier ». Le rapport, la ligne « En clair », le bloc `revo-flow:bilan` (`porteAveugle`), l'historique et la note du coffre disent la même chose, La PR reste proposée sur une porte aveugle, et sa question comme sa description disent « non vérifié : porte aveugle ». Sans fichier modifié, rien à pousser : pas de PR.
- **Triche** : une triche du diff (`.skip`, assertion retirée, `as any`, `@ts-ignore`…) garde la porte rouge. L'orchestrateur reçoit les lignes : il corrige, ou soumet chaque triche à l'utilisateur par l'action `exception`. Acceptée, la porte repasse au vert ; refusée, elle reste rouge.

### Lancement mobile et worktree voisin (v3.15)

- **Commande de lancement** : la preuve mobile lance l'app comme le projet. D'abord les configurations `dart` de `.vscode/launch.json` (commentaires admis), sinon les flavors de `android/app/build.gradle(.kts)` avec `--dart-define-from-file=env/<flavor>.json` si ce fichier existe, sinon `flutter run` nu. Sur iOS, `--flavor` n'est passé que si le schéma Xcode du même nom existe.
- **Choix gardé** : la configuration et l'appareil choisis sont gardés par projet. Les flows suivants les reproposent en un tap : **Lancer (staging sur SM A515F)**, **Changer** ou **Pas cette fois**. `/revo-flow doctor` montre la commande retenue.
- **Échec rapide** : un build qui casse tôt (« no .apk », flavor inconnu, Gradle en échec, fichier env absent) est dit aussitôt, avec la configuration essayée, sans attendre le délai. Les critères qui en dépendaient finissent « non vérifiable ».
- **Lancement précoce** : si un critère ou la tâche du vérificateur parle de preuve mobile, la question de lancement part dès que les autres agents ont fini ; le vérificateur attend ce lancement au lieu d'en relancer un.
- **Worktree voisin** : quand toutes les écritures du flow hors de la racine tombent dans un seul autre worktree du même dépôt (`../router_app-1021`), la porte y lance ses commandes et y calcule ses fichiers et son diff, le rapport et le bloc `revo-flow:bilan` le nomment avec ses fichiers, et les garde-fous ne signalent plus ces écritures « hors dépôt ». Deux worktrees ou une écriture ailleurs : rien ne change.
- **Vérificateur dans le worktree (v3.16.1)** : jusque-là, le vérificateur lançait ses commandes depuis la racine de la session, donc sur le code de main, et `cd <worktree> && …` lui était refusé : sur router_app, ses critères finissaient « non vérifiables » alors que les commandes passaient. Sa tâche donne maintenant le worktree et la commande exacte, `cd "<worktree>" && flutter analyze`, et `git -C "<worktree>" diff` pour git. Son filtre accepte cette seule forme d'enchaînement : un `cd` vers le worktree adopté par la porte (ou la racine), exactement, puis une commande déjà permise depuis ce dossier. Un second `cd`, un autre `&&`, un `;`, un `|` ou un autre dossier restent refusés, et le refus redonne la forme permise. Sa revue d'architecture lit aussi la branche dans le worktree.

### Tests moins longs (v3.16)

Mesuré sur 7 jours de flows dans une app Flutter (409 fichiers de test) : la porte ne lance que les tests liés, mais les sous-agents lançaient eux-mêmes des dossiers entiers et des suites complètes, malgré la consigne, parfois plusieurs en même temps (une suite d'une heure). La consigne devient un refus, plus un verrou.

- **Tests larges refusés aux sous-agents** : pendant un flow dont la porte est active, une commande de tests d'un sous-agent implémenteur (`flutter test`, `dart test`, `fvm flutter test`, `npm test`, `npm run test…`, `yarn test`, `pnpm test`, `npx vitest`, `vitest`, `npx jest`, `jest`, `bun test`) est refusée si elle ne nomme aucun fichier de test, ou vise un dossier, un motif ou un filtre de nom. Les fichiers de test qu'il écrit ou modifie, nommés (`flutter test test/x_test.dart`, `--plain-name` ou `-t` compris), passent. `cd … &&`, `FULL_TESTS=1 …`, `sh -c` et `cmd /c` sont suivis. L'orchestrateur, le vérificateur, un Explore, une session hors flow et une porte à `off` ne sont jamais refusés. La consigne des agents dit la même chose.
- **Verrou machine** : une seule commande de tests à la fois sur la machine, toutes sessions confondues, orchestrateur, sous-agents, hors flow et porte compris (la porte le prend autour de ses tests, pas du lint ni du typage). Le verrou est un fichier, `~/.claude/revo-flow/tmp/tests.lock`, qui dit qui le tient (acteur, projet, commande abrégée) et depuis quand ; son détenteur le rafraîchit toutes les 20 s. Un verrou abandonné (plus de battement depuis 90 s, durée annoncée dépassée, ou détenteur de la session disparu) est repris. Une commande attend au plus 10 min (`VERROU_ATTENTE_MAX_MS`), puis est refusée : « un autre lancement de tests tourne : l'agent « Front » (router_app), « flutter test … », depuis 3 m 12 ». La porte, elle, lance quand même au-delà et le note. Après avoir écrit le verrou, le preneur attend 100 à 400 ms au hasard et relit : de deux prises simultanées, seule la dernière écriture garde le verrou, l'autre retourne en attente. Une commande qu'un vérificateur ne peut pas lancer est refusée par son filtre avant d'attendre le verrou. Si le processus de pause (`sleep`) échoue, l'attente retombe sur l'horloge du mod, dans le budget du hook, puis la commande est refusée tout de suite avec la raison. Une commande de tests en arrière-plan (`run_in_background`) garde le verrou pendant son `timeout` (10 min par défaut), plus une minute : le moteur ne dit pas à un hook quand une tâche de fond finit.

## Flow vérifié

Depuis la v2, un flow ne finit plus « terminé » sur un lint, un typage ou un test rouge sans que quelqu'un l'ait décidé en le sachant. revo-flow **exécute lui-même** les vérifications du projet (zéro token : ce sont des commandes, pas un modèle) ; ce qu'un agent écrit (« j'ai lancé les tests, tout passe ») ne compte pas. Il ne corrige rien et ne relance personne : il rapporte, l'orchestrateur décide.

- **Commandes du projet** : au premier flow d'un projet, revo-flow les déduit (scripts de `package.json`, `pubspec.yaml`, CI, `biome.json`, `tsconfig.json`…) : ESLint, Biome, `tsc`, `nuxi typecheck`, `vue-tsc`, `vitest related`, `jest --findRelatedTests`, `dart analyze`, `flutter test` sur les tests liés, `codegen` ou `build_runner` quand un fichier source de génération change. Deno (`deno test`, `check`, `lint`, `fmt --check`) vient de la CI, en natif ou par l'image Docker officielle (v3.17, voir « Deno à la porte »). Un dépôt de mod Claude Code (`.claude-plugin/plugin.json`) reçoit `claude plugin validate .` (lint) et, s'il a des `*.test.ts` ou `*.test.tsx`, `claude plugin test .` (tests, portée projet, format `bun-test`, sans base de référence : ses erreurs sont « nouvelle ? »). Un dialogue montre les commandes exactes, leur portée et leur source : **Utiliser**, **Ajuster** ou **Pas de vérification**. Elles sont rangées dans le graphe (`projet.verif`) et redemandées si un manifeste change. Sans personne pour répondre (`claude -p`), **Utiliser** bascule en mode observateur : la vérification tourne, sans bloquer. Échap : pas de vérification pour ce flow. Sous Windows, `npx`, `npm` et `flutter` passent par `cmd /c`.
- **Portée ciblée** : les fichiers modifiés du flow, les tests liés (par la commande, ou par les arêtes `teste` du graphe en Dart), le typage du projet une seule fois par porte, le tout découpé par paquet dans un monorepo. Un test rouge est relancé seul : vert à la relance, il est noté **instable** et ne bloque plus. Les tests qui demandent un service (sandbox, base locale) sont exclus. Le `build` (`nuxt build`, `nest build`) reste hors porte. Une commande dure 10 min au plus (pas de `spawn`) : une suite plus longue n'a rien à faire dans la porte. Le délai d'une commande est appris de ses lancements précédents ; un lancement qui le dépasse est **relancé une fois au délai maximal** (10 min) avant d'être déclaré en panne. Les tests liés sont découpés en paquets d'après la durée apprise par fichier (`dureeParFichierMs`, 200 s par paquet, `PAQUET_MS`). Une commande au format `texte` qui sort en code non nul sans rien de lisible donne une erreur bloquante, plus un état « erreur ».
- **Base de référence** : pendant la planification, en arrière-plan, revo-flow lance lint et typage sur le projet (rien n'est modifié) et garde les signatures des erreurs (sans numéro de ligne), par commit, pour les 3 derniers. À la porte, seules les erreurs **nouvelles** comptent ; les préexistantes sont montrées à part. Une commande sans base (tests liés) donne « nouvelle ? », que l'utilisateur tranche.
- **Porte de fin** : quand tous les agents ont fini, la porte démarre aussitôt, pendant que l'orchestrateur relit. À la conclusion de l'orchestrateur, vert : le flow se termine « vérifié ✓ ». Rouge : sa fin est refusée et il reçoit les erreurs nouvelles (30 au plus, groupées par fichier, 4 000 tokens au plus, avec le chemin de la sortie complète), puis corrige lui-même, reprend un agent par `SendMessage` ou en relance un. **3 tentatives** au plus, puis un dialogue : **Terminer non vérifié**, **Une tentative de plus** ou **Voir le détail**. Si revo-flow plante, la porte s'ouvre et le flow est marqué « non vérifié (erreur de revo-flow) ».
- **Porte de fin sans hook Stop (v3.10)** : un plugin géré peut sauter le hook `classic.Stop` de revo-flow (cc-plugin-sec-default le fait) ; le tour de l'orchestrateur finit alors sans que la porte le bloque. revo-flow juge donc la porte à la fin du tour (repli) : verte, le flow se termine ; rouge, l'orchestrateur est relancé avec le rapport d'erreurs. Le saut est compté dans le store (nombre, dernière date) et signalé par un toast, une fois par session ; `/revo-flow doctor` a une ligne « Porte de fin ».
- **Porte en panne** (v3.6) : une commande en délai dépassé (même après la relance au délai maximal) ou plantée, sans aucune erreur nouvelle, ne finit plus en silence. Un dialogue demande **Relancer la porte** (2 fois au plus), **Terminer non vérifié** ou **Voir le détail** (la sortie s'ouvre, la question revient). Sans personne à qui demander ou dialogue fermé : terminé non vérifié. Le verdict dit « non vérifié (porte en panne : …) », l'historique « ✗ panne ».
- **Critères ko** (v3.6) : porte verte et un critère jugé `ko` par le vérificateur, la conclusion est refusée et chaque critère ko est renvoyé à l'orchestrateur avec sa preuve, sur le modèle de la revue d'architecture (mêmes 3 tentatives, puis **Terminer malgré** ou **Une tentative de plus** ; l'action `exception` de l'outil `verif` marche aussi). Un critère `non vérifiable` ou sans verdict ne bloque pas. Ordre : porte, critères, architecture. Si tu termines malgré un `ko`, l'état reste « vérifié » et la PR reste proposée, comme pour l'architecture ; le verdict affiche « vérifié ✓ · critères 6/8 · 1 ko ». Sans personne à qui demander, le flow se termine au plafond de tentatives ; dialogue fermé : une tentative de plus.

**Outil `mcp__revo-flow__verif`**, pour l'orchestrateur et les agents :

| Action | Effet |
| --- | --- |
| `lancer` | orchestrateur : lance la vérification sur tout le flow (ou les fichiers donnés). Les sous-agents ne vérifient pas : la porte le fait une seule fois, quand tous ont fini, et un agent renvoyé corriger reçoit une tâche « Corriger la porte (…) » dans sa barre |
| `resultat` | tous : le dernier résultat (commandes, erreurs nouvelles, préexistantes, instables) |
| `commandes` | orchestrateur seul : une liste de commandes corrigée, ou des tests à exclure ; toujours reposée à l'utilisateur |
| `exception` | orchestrateur seul : terminer malgré le rouge, un critère ko ou une revue d'architecture ko, avec un motif ; toujours reposée à l'utilisateur |
| `degeler` | orchestrateur seul : rouvrir un test gelé, avec un motif ; toujours reposée à l'utilisateur |
| `web` | vérificateur et orchestrateur : démarre (ou reprend) le serveur de dev du projet pour la preuve web et rend l'URL ; toujours demandée à l'utilisateur ; voir « Preuve web ». Sur une app mobile, renvoie vers `mobile` |
| `mobile` | vérificateur et orchestrateur : choisit l'appareil, lance (ou reprend) l'app du projet pour la preuve mobile et dit quand elle est à l'écran ; toujours demandée à l'utilisateur ; voir « Preuve mobile » |

**Critères d'acceptation, vérificateur, tests gelés** (sur décision de l'orchestrateur, jamais automatiques ; ≈ 0,5 à 1,3 € de plus par flow) :

- **Critères** : le plan peut porter 1 à 8 critères vérifiables (C1 à C8), montrés à la validation du plan et dans `plan.md`. Chacun doit pouvoir être rejoué par le vérificateur (commande, test nommé, preuve web ou mobile) : un banc externe ou une recette manuelle finit « non vérifiable ». Un critère `ko` bloque la conclusion (voir « Critères ko »).
- **Testeur** : un agent de tâches `test` traduit les critères en tests, à partir de la spec et des interfaces, pas du code écrit ; il ne touche qu'aux fichiers de test. Ses tests **restent dans le dépôt**.
- **Tests gelés** : à la fin du testeur, ses fichiers sont gelés par hash git. Un `Edit` ou `Write` d'un autre agent ou de l'orchestrateur dessus est refusé (le refus se ferme : un plantage refuse aussi), et une modification par Bash est détectée à chaque porte. Seul `degeler`, confirmé par l'utilisateur, les rouvre.
- **Vérificateur** `revo-flow:verifier` : en lecture seule (aucun `Edit`, `Write` ni `NotebookEdit`, Bash limité aux lectures (git, `gh` en lecture, `rg`, `find`, `jq`…), aux commandes confirmées et à leurs variantes ciblées, lancées dans le worktree du flow par `cd "<worktree>" && …` quand le flow y écrit, et à Deno par l'image Docker officielle, dépôt monté en lecture seule ; le refus liste ce qui passe), contexte neuf, prompt calibré. Pour chaque critère il rend `ok`, `ko` ou `non vérifiable`, avec la preuve exécutée ; un critère sans verdict compte « non vérifiable ».
- **Triche** : le diff du flow est cherché pour `.skip`, `.only`, `xit`, `test.todo`, moins d'`expect` dans un test modifié, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `biome-ignore`, `as any`, ou une configuration de lint, de test ou de typage modifiée. Un test gelé ou un garde-fou modifié garde la porte rouge jusqu'à la réponse de l'utilisateur ; les autres motifs sont signalés sans bloquer.

**Option `verif`** (`/config`) : `bloquer` (défaut) tient la porte ; `observer` lance et affiche la vérification sans jamais bloquer ; `off` ne fait rien.

**Affichage** : section « Vérification » du panneau (une ligne par commande : état, fichiers, erreurs nouvelles, durée ; tentative n/3 ; tests gelés ; triches ; critères ; boutons **Détail**, qui ouvre la sortie complète, et **Relancer**), segment de bande `vérif ✓ 3/3` (le coût et le plafond : `0,41 € / 1,80 €`), `vérif ✗ typecheck (2)` ou `vérif …`, notification de fin « vérifié ✓ · critères 6/8 · 1 ko » ou « non vérifié (typecheck ✗) », colonne « vérif » de l'historique (`✓`, `✗ accepté`, `✗`, `✗ erreur`, `✗ panne`, `observé`, `—`, avec les critères : `✓ · critères 6/8 · 1 ko`). Les sorties complètes sont dans `~/.claude/revo-flow/verif/<date>-<flow>/` (les 20 derniers flows gardés).

**Mesure** : le journal du graphe note pour chaque flow l'état de la vérification, ses tentatives, ses erreurs nouvelles et sa durée. La section « Cache » du panneau en tire le taux d'échappement (flows observés rouges), la part de flows rouges au premier passage, les erreurs nouvelles attrapées, les flows acceptés non vérifiés et la durée moyenne de la porte.

### Preuve web

Depuis la v3.0, le vérificateur peut **voir l'application tourner**. C'est ce que ni le lint, ni le typage, ni les tests unitaires ne voient : page blanche, erreur d'hydratation, erreur console, appel réseau en 4xx ou 5xx, composant absent, texte de traduction manquant. Elle n'est lancée que pour un flow avec des critères, quand le vérificateur la demande (≈ 0,2 à 0,6 $ et 1 à 3 min de plus).

- **Déroulé** : le vérificateur appelle l'action `web` de l'outil `verif`. revo-flow détecte le serveur de dev : script `dev` de `package.json`, sinon un `start` qui lance `nuxt`, `next dev`, `vite`, `astro dev` ou `ng serve` ; gestionnaire d'après le lockfile (npm, pnpm, yarn, bun) ; port lu dans le script, `.env` (`PORT=`), `nuxt.config.*` (`devServer.port`), `vite.config.*` (`server.port`), sinon le défaut du framework (Nuxt et Next 3000, Vite 5173, Astro 4321, Angular 4200). Un dialogue demande « Démarrer « npm run dev » pour <projet> (port 3000) ? » : **Démarrer** ou **Pas cette fois**. Sans personne à qui demander (`claude -p`) : pas cette fois ; dialogue fermé (Échap) : état « fermé », distinct du refus explicite. Sur **Démarrer**, le serveur part (`cmd /c` sous Windows), revo-flow lit sa sortie jusqu'à l'URL (« Local: http://localhost:3000 »), 90 s au plus ; port pris ou serveur mort, il le dit.
- **Port déjà pris** : revo-flow demande « Utiliser http://localhost:3000 pour la preuve web ? » et ne tue rien.
- **Navigation** : le vérificateur reçoit l'URL et navigue avec l'extension **Claude in Chrome** (`navigate`, `read_page`, `find`, `computer` pour la capture, `read_console_messages`, `read_network_requests`), **seulement sur cette origine** : une autre origine est refusée (le navigateur de l'utilisateur n'est pas à lui), et tout outil navigateur est refusé tant qu'aucun serveur n'est accordé.
- **Ce qu'est une preuve** : l'URL visitée, l'élément ou le texte vu, le nombre d'erreurs console et de réponses 4xx/5xx, et « capture n ». Une capture seule n'est pas une preuve. Le verdict du critère porte `"web": true`.
- **Captures** : chaque capture d'écran du vérificateur est rangée avec les sorties du flow, `~/.claude/revo-flow/verif/<date>-<flow>/capture-n.png.txt` (texte base64), décodée en `capture-n.png` quand `certutil` ou `base64` est là. Le panneau les montre (bouton **capture**) et le rapport de flow les lie.
- **Fin** : le serveur démarré par revo-flow est toujours arrêté en fin de flow (ou par **Tout arrêter**). Un serveur qui tournait déjà n'est jamais touché.
- **Connexion** : revo-flow ne stocke ni ne lit aucun compte de test. Si l'application demande une connexion, définis la variable d'environnement `REVO_WEB_LOGIN` pour ton serveur de dev (c'est lui qui la lit) ; revo-flow signale seulement si elle est définie ou absente (`/revo-flow doctor`, consigne du vérificateur). Le vérificateur n'entre jamais d'identifiant : une page de connexion sans la variable donne « non vérifiable ».
- **Option `web`** (`/config`) : `extension` (défaut) : comme ci-dessus ; `devtools` : en plus, le serveur MCP **Chrome DevTools** (`npx chrome-devtools-mcp@1.14.0 --isolated`, version épinglée) est déclaré pour le vérificateur, en repli quand l'extension n'est pas là (`navigate_page`, `take_snapshot`, `take_screenshot`, `list_console_messages`, `list_network_requests`) ; `off` : aucune preuve web, l'action `web` répond que c'est désactivé.
- **Mesure** : le journal du graphe note la preuve web de chaque flow (état, captures, verdicts web, ko web), pour compter d'abord « combien de flows où la preuve web trouve ce que la porte n'a pas vu ».
- **Limites** : l'extension Claude in Chrome est requise (ou l'option `devtools`) ; seuls les serveurs Nuxt, Next, Vite, Astro et Angular sont reconnus ; une application sans script `dev` n'a pas de preuve web ; un seul navigateur, une seule taille ; un `build` n'est pas servi. Une app mobile passe par la preuve mobile ci-dessous.

### Preuve mobile

Depuis la v3.1, le même vérificateur peut **voir une app mobile tourner**, sur un téléphone branché ou dans un émulateur. revo-flow choisit tout seul la preuve qui vaut pour le projet : une app **Flutter** (`pubspec.yaml` qui dépend de `flutter`), **Expo** ou **React Native** (`package.json`) → preuve mobile ; sinon un serveur de dev → preuve web. Ce qu'elle attrape : écran rouge (exception de build de widget), débordement de rendu (« RenderFlex overflowed »), navigation cassée, texte manquant, régression visuelle grossière. Tout se passe **en direct, sous tes yeux** : l'émulateur s'ouvre avec sa fenêtre (jamais `-no-window`), l'app se lance sur l'appareil que tu regardes, chaque action du vérificateur s'affiche dans le panneau (« Mobile toucher 540,1660 », « Mobile capture ») et la dernière capture y est montrée ; le vérificateur est refusé s'il est lancé en arrière-plan.

- **Appareils** : `flutter devices --machine` et `flutter emulators` sur Flutter ; `adb devices -l`, `emulator -list-avds` et `xcrun simctl list devices` (macOS) sur Expo et React Native. Ordre de préférence : téléphone branché (USB ou Wi-Fi) capable de capture, puis émulateur Android ou simulateur iOS déjà allumé, puis iPhone branché, puis un émulateur à démarrer. Plusieurs candidats : le dialogue te laisse choisir (3 au plus).
- **Déroulé** : le vérificateur appelle l'action `mobile` de l'outil `verif`. Un dialogue demande « Lancer l'app Flutter de <projet> sur SM A515F (téléphone branché, Android 13) ? » ou « Démarrer Pixel 8 (émulateur, à démarrer) (sa fenêtre s'ouvrira) puis y lancer l'app ? » : **Lancer** ou **Pas cette fois**. Sans personne à qui demander (`claude -p`) : pas cette fois ; dialogue fermé (Échap) : état « fermé », distinct du refus explicite. Sur **Lancer** : l'émulateur part s'il le faut (`flutter emulators --launch`, `emulator -avd`, ou `xcrun simctl boot` puis `open -a Simulator`), revo-flow attend qu'il soit connecté (`sys.boot_completed`, 3 min au plus), puis lance l'app (`flutter run -d <id>`, `npx expo run:android --device <id>`, `npx react-native run-android --deviceId <id>` ou leurs équivalents iOS ; `cmd /c` sous Windows) et lit sa sortie jusqu'à « A Dart VM Service … is available at », « Starting the app », « Bundling complete »… 15 min au plus (le premier build Gradle ou Xcode est long) ; un build qui échoue (« FAILURE: Build failed », « Error launching application ») est dit.
- **Outil `mobile`** (vérificateur seul, une fois l'app à l'écran) : `capture` écrit `capture-n.png` dans les sorties du flow (`flutter screenshot`, `adb screencap` puis `pull`, ou `xcrun simctl io screenshot`) et le vérificateur la lit avec `Read` ; `arbre` rend les vues à l'écran (uiautomator : classe, texte, id, **centre** de chaque vue, pour toucher) ; `journal` compte les exceptions Flutter, les débordements et les erreurs (sortie de l'app, puis `adb logcat`) ; `toucher` (x, y), `glisser` (x1, y1, x2, y2), `texte`, `touche` (retour, accueil, entree) passent par `adb shell input`. Sur iOS, seules `capture` (simulateur) et `journal` existent ; un iPhone branché sans Flutter n'a pas de capture.
- **Ce qu'est une preuve** : l'écran vu (texte de l'arbre ou de la capture), le nombre d'exceptions, de débordements et d'erreurs du journal, et « capture n ». Une capture seule n'est pas une preuve. Le verdict du critère porte `"mobile": true`.
- **Captures** : `~/.claude/revo-flow/verif/<date>-<flow>/capture-n.png`, avec son `capture-n.png.txt` (base64, pour le panneau). Le panneau les montre (bouton **capture**) et le rapport de flow les lie (« Preuve mobile : app Flutter « flutter run -d … » sur SM A515F, 2 captures »).
- **Fin** : l'app lancée par revo-flow est toujours arrêtée en fin de flow (ou par **Tout arrêter**) ; l'émulateur ou le simulateur que revo-flow a démarré est éteint (`adb emu kill`, `xcrun simctl shutdown`). Un appareil déjà allumé, ou un téléphone, n'est jamais touché.
- **Option `mobile`** (`/config`) : `appareil` (défaut) : comme ci-dessus ; `mcp` : en plus, le serveur MCP **mobile-mcp** (`npx @mobilenext/mobile-mcp@1.0.21`, version épinglée) est déclaré pour le vérificateur (liste des éléments, toucher, glisser, saisie, capture sur Android et simulateur iOS), ses outils ne passent qu'une fois l'app prête ; `off` : aucune preuve mobile, l'action `mobile` répond que c'est désactivé.
- **Mesure** : le journal du graphe note la preuve mobile de chaque flow (état, captures, verdicts mobile, ko mobile), comme la preuve web.
- **Limites** : Flutter, Expo et React Native seulement ; pas de geste ni d'arbre des vues sur iOS (capture et journal seulement) ; pas de hot reload ; un iPhone branché n'a de capture qu'avec Flutter ; iOS demande macOS ; le premier build Gradle ou Xcode peut dépasser les 15 minutes (relance l'action `mobile`, l'app est alors déjà construite).

### Livraison : la PR ou la MR en fin de flow (v3.4 GitHub, v3.5 GitLab)

À la fin d'un flow **vérifié**, sur un dépôt GitHub avec `gh` connecté ou GitLab avec `glab` connecté (GitLab auto-hébergé compris), revo-flow propose d'ouvrir la PR (la MR sur GitLab) : « Flow vérifié. Commiter 3 fichiers du flow sur une nouvelle branche revo/code-promo, la pousser et ouvrir une PR vers main ? » avec **Brouillon**, **Prête à relire** ou **Pas maintenant**. Sur une branche qui a déjà une PR ouverte : **Pousser sur la PR**.

- **revo-flow fait les commandes lui-même**, pas l'orchestrateur : sur la branche par défaut, il crée `revo/<titre>` (suffixée `-2`, `-3`… si le nom est pris) ; sur une branche de travail, il la garde. Il commite **les seuls fichiers du flow** (ceux que ses agents ont modifiés, et ceux que git voit changés depuis le lancement), jamais `git add -A` sur tout le dépôt ; une suppression ou un renommage du flow part en entier, une modification faite avant le flow reste à toi. La question signale un fichier qui avait déjà des modifications avant le flow, un fichier changé hors des outils du flow (commande d'un agent, ton éditeur), et les commits de la branche pas encore poussés. Le message suit le style de tes derniers commits (gitmoji, commits conventionnels, ou le titre seul), avec le résumé du plan en corps. Tes hooks git tournent.
- **Push nommé, PR, rapport** : `git push -u origin <branche>:<branche>` (la garde anti-merge le laisse passer ; une branche qui suit déjà une autre branche d'`origin` pousse là où est sa PR), puis `gh pr create --base <branche par défaut> --body-file <rapport du flow>` (avec `--draft` pour un brouillon). La branche par défaut vient d'`origin/HEAD`, sinon de `gh repo view` ; illisible, rien n'est proposé. Un rapport plus long que ce que GitHub accepte est coupé dans `<titre>.pr.md`, avec le chemin du rapport complet. La question arrive en fin de flow sans retenir la fin du tour. Le lien de la PR est ajouté au rapport (section « Livraison ») et donné dans un toast et une notification.
- **GitLab** : l'hôte du remote `origin` est reconnu comme GitLab s'il est connu de `glab` ou s'il contient « gitlab » : un GitLab hébergé par l'entreprise sous un autre nom marche donc dès que `glab auth login --hostname <hôte>` est fait (`/revo-flow doctor` le soupçonne aussi d'après un `.gitlab-ci.yml`, et le dit). Chaque commande `glab` reçoit `--repo` avec le projet d'`origin`, là où revo-flow pousse (sinon `glab` préférerait un remote `upstream`) ; la branche par défaut vient d'`origin/HEAD`, sinon de `glab repo view` ; la MR est créée par `glab mr create --source-branch … --target-branch … --description <rapport> --yes` (`--draft` pour un brouillon). `glab` ne lit pas la description dans un fichier : le rapport est coupé à 25 000 caractères comptés une fois échappés (guillemets et antislashs comptent double), avec le chemin du rapport complet. `glab` pas connecté : un toast dit comment s'y connecter ; en erreur (certificat interne, réseau), le toast et `doctor` montrent l'erreur au lieu de dire qu'il manque.
- **Jamais de merge** : le toast dit de taper `/ship` pour la revue et le suivi (CI, conflits, commentaires ; sur GitLab, avec la branche de base) ; le merge reste à toi. `/ship` ne peut être lancé que par toi.
- **Une étape qui échoue** (hook de commit, push refusé, `gh` en erreur) arrête la livraison et le dit dans un toast ; rien n'est défait.
- **Rien n'est proposé** pour un flow non vérifié, observé ou arrêté, sans `gh` ou `glab` connecté, hors GitHub et GitLab, ou sans personne à qui demander (`claude -p`). `/revo-flow doctor` montre la forge, l'état de `gh` ou `glab` et la branche par défaut sur la ligne `Livraison`.
- **Option `livraison`** (`/config`, oui par défaut) : `non` : rien n'est proposé.

### Garde anti-merge (v3.3)

revo-flow refuse toute commande de Claude qui **fusionnerait** une PR ou une MR, ou **pousserait sur la branche par défaut**. Le merge reste à toi, depuis GitHub ou GitLab. Corriger, pousser sur une branche de travail, ouvrir ou mettre à jour une PR ou une MR, approuver : tout cela passe.

- **Partout** : dans un flow ou non, pour la session comme pour un sous-agent, en Bash comme en PowerShell. Une PR suivie par `/ship` ou `/steward` est donc couverte pour les commandes que Claude tape (Claude Code bloque déjà lui-même le merge pendant un suivi : la garde est une barrière de plus).
- **Refusé** : `gh pr merge` (avec ou sans `--auto`), `glab mr merge` et `accept`, les options `glab` qui arment l'auto-merge, les API de merge REST et GraphQL de GitHub et GitLab (`…/pulls/<n>/merge`, `…/merges`, écriture de `git/refs/heads/main`, `…/merge_requests/<n>/merge`, train de merge, `mergePullRequest`, `mergeBranch`, `enqueuePullRequest`, `merge_when_pipeline_succeeds=true`…), les options de push GitLab qui fusionnent (`-o merge_request.merge_when_pipeline_succeeds`, `merge_request.auto_merge`), les écritures directes sur une branche protégée par l'API (fichier par `contents`, commit ou fichier GitLab, `createCommitOnBranch`, `updateRef`), et `git push` vers `main`, `master` ou la branche par défaut d'`origin` (refspec, suppression, `--all`, `--branches`, `--mirror`).
- **Un push nomme sa branche** : `git push`, `git push origin` ou `git push -u origin HEAD` sont refusés, car leur destination dépend du dossier où se trouve le shell, de `push.default` et de l'amont, que la garde ne peut pas lire sûrement. `git push -u origin <branche>` passe.
- **Lu, pas exécuté** : la commande est analysée (chaînes `&&` `;` `|`, sous-shells, `$(…)` et backticks même entre guillemets doubles, `sh -c`, `cmd /c`, `eval`, heredoc, here-string ou tube donné à un shell, `sudo`/`env`/`xargs`/`timeout`, redirections comme `2>&1`, commentaires, backtick de PowerShell qui échappe ou continue la ligne, chemins Windows comme `C:\…\gh.exe`) ; un message de commit, un heredoc cité, le `--body` ou le `--title` d'une PR, ou un `grep` qui cite ces commandes passe. Pour un push, revo-flow lit la branche par défaut d'`origin/HEAD` avec git, là où le push tourne (en suivant les `cd` et `git -C` qui le précèdent) ; `main` et `master` sont protégées de toute façon.
- **Une deuxième barrière, pas la garantie** : une commande assez détournée peut passer. La vraie garantie est la **protection de branche côté serveur** : sur GitLab, *Allowed to merge* réservé aux Maintainers et une approbation requise ; sur GitHub, une règle de branche qui demande une approbation.
- **Option `gardeMerge`** (`/config`, « Garde anti-merge ») : activée par défaut ; `non` coupe la garde.

### Garde-fous du flow (v3.10)

Pendant un flow, l'orchestrateur et chaque sous-agent passent par trois gardes, sur leurs appels d'outil :

- **Secrets** : la lecture d'un fichier de secrets (`.env`, `*.pem`, `*.key`, `id_rsa`, `~/.claude/*.json`…), par `Read` ou par une commande qui lit le fichier (`cat`, `grep`, `Get-Content`…). `.env.example` et `.env.sample` passent.
- **Destructif** : `git push --force`, `git reset --hard`, `git clean -fdx`, `rm -r` hors du dépôt, `DROP TABLE`, `curl … | sh`.
- **Hors dépôt** : une écriture (`Edit`, `Write`, `NotebookEdit`) hors du dépôt. Les scratchpads de la session, `~/.claude/revo-flow` et `~/.claude/plans` passent.

Option `garde` : `avertir` (défaut) affiche un toast et laisse passer l'appel ; `refuser` le refuse avec son motif ; `off` coupe la garde. Hors flow, rien n'est gardé. Chaque déclenchement est compté au journal (`garde: { avertis, refus }`) et listé dans la section « Garde-fous » du rapport.

**Ce qu'elle ne fait pas** : détecter une injection de prompt ; résoudre une variable inconnue (`rm -rf $DIR`) ; suivre un `cd` qui change la cible d'un `rm` qui suit ; voir un heredoc donné à `bash`. C'est une lecture de la commande, au mieux : une commande détournée peut passer.

### Code Mode (v3.6.1)

Claude Code a un mode expérimental, **Code Mode** (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, v2.1.323 et suivantes ; v2.1.327 pour les mods qui interceptent les appels) : le modèle n'a plus qu'un outil, `REPL`, et tous ses appels (shell, fichiers, MCP) partent d'un script JavaScript. revo-flow y tourne sans réglage.

- **Essayé sur Claude Code 2.1.332**, dans un dépôt jetable sans remote : `git push origin main` et `gh pr merge` sont refusés par la garde anti-merge sous les trois formes d'appel (`tools.Bash`, `Bash`, `` $`…` ``) ; un outil retiré à un agent (`Edit`, `Write`) n'existe pas dans son script, et le script ne peut ni importer un module ni atteindre `process`, `require`, `Bun` ou `fetch` ; un flow complet (plan, agent lancé et suivi, fichier attribué à l'agent, rapport) se déroule.
- **Pas essayé** : un flow avec porte, tests gelés et vérificateur en Code Mode. Ils passent par le même hook que la garde anti-merge, mais ce n'est pas une preuve.
- **Coffre Obsidian (v3.9)** : il passe par les mêmes canaux que le cache et les papercuts (le `context` de la commande, la fin du prompt des agents, l'outil MCP `coffre`). Essayé sur Claude Code 2.1.332 : le brief arrive dans le contexte de la commande, et `chercher` et `lire` répondent depuis un script (`tools['mcp__revo-flow__coffre'](…)`). La note de flow s'écrit aussi dans `Cerveau/revo-flow/Flows/`, avec le hub « Flows revo-flow ».
- **Preuve web** : d'après la documentation de Claude Code, l'extension Claude in Chrome n'est pas disponible en Code Mode ; l'option `web` à `devtools` garde le repli Chrome DevTools MCP.
- **Reprise** : `claude --resume` et `--continue` exigent la même variable que la session d'origine.
- **Porte de fin (v3.10)** : cas vu en Code Mode : un plugin géré (cc-plugin-sec-default) a sauté le hook `classic.Stop` ; la porte tournait en fond, verte, sans bloquer le tour. Le repli décrit dans « Flow vérifié » la juge désormais à la conclusion. Pas encore essayé avec une porte rouge en Code Mode.
- **`/revo-flow doctor`** : la ligne `Code Mode` dit s'il est actif, et rappelle ces deux points quand il l'est.
- **Activer** : `{"env": {"CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": "1"}}` dans `~/.claude/settings.json` (les réglages d'un projet sont ignorés pour cette variable) ; avec `claude -p`, la passer par `--settings`. Le mode est expérimental et peut changer ou disparaître.

### Papercuts et agent bloqué (v3.7)

Idée tirée de l'article d'Uber Engineering du 24 novembre 2026 sur l'évaluation de leurs skills d'agents : les agents signalent eux-mêmes ce qui les gêne, une session qui part mal se reconnaît à ses échecs d'outils en série, et un worker rend un résumé borné.

- **Papercut** : quand une commande, un script, une doc ou un outil gêne un sous-agent (option refusée, erreur silencieuse, doc fausse, test instable), la consigne lui dit de ne pas s'acharner et d'appeler l'outil `mcp__revo-flow__papercut` : `cible` (`projet`, `revo-flow` ou `outil`), `quoi` (ce qu'il essayait) et `obtenu` (ce qui s'est passé) obligatoires, `attendu`, `correctif` et `contournement` facultatifs ; chaque texte est tronqué à 300 caractères. Puis il continue autrement.
- **Rangement** : par projet, dans le store du plugin (clé `papercuts:<projet>`), 50 au plus (les plus anciens tombent). Deux signalements de la même gêne (même cible, même outil, même erreur à chiffres et chemins près) sont fusionnés : le compteur « vu ×n » monte, le correctif et le contournement sont mis à jour s'ils sont fournis.
- **Retour aux flows suivants** : les 5 papercuts les plus vus vont dans le contexte de `/revo-flow`, les 3 plus vus dans le prompt de chaque sous-agent, avec leur contournement : « Évite ces pièges ».
- **Agent bloqué** : revo-flow compte les appels d'outils et les échecs de chaque sous-agent. Après **3 échecs de suite** (ou 2 fois la même erreur), un toast « semble bloqué » est affiché une fois, la carte de l'agent montre « ⚠ semble bloqué », et le résultat de l'outil porte une consigne : arrêter de réessayer à l'identique, relire l'erreur, changer d'approche et signaler la gêne. Un succès efface l'alerte. Les éclaireurs et les outils de revo-flow ne comptent pas.
- **Réponse finale bornée** : la consigne de chaque sous-agent limite sa réponse finale à **15 lignes** (ce qu'il a fait, les fichiers touchés, ce qui reste ouvert), sans code ni journal recopiés : l'orchestrateur relit les fichiers s'il en a besoin. Toujours actif, quelle que soit l'option.
- **Affichage** : ligne « papercuts : n ce flow · n au projet » dans le panneau, section « Papercuts et trajectoire » du rapport (papercuts du flow, appels d'outils et échecs par agent), champs `papercuts` et `echecsOutils` du journal.
- **`/revo-flow papercuts`** liste ceux du projet ; **`/revo-flow papercuts clear`** les efface après confirmation.
- **Option `papercuts`** (`/config`, oui par défaut) : `non` retire l'outil, la consigne, le suivi des échecs et l'alerte ; la réponse bornée reste.

### Bilan des flows et goût de l'utilisateur (v3.13)

Trois idées tirées de l'article de Greg Isenberg sur les agents : relire les dernières sessions et regrouper les échecs qui reviennent, ne garder un changement que si le score monte (les évals), et un fichier de goût qui se remplit par les refus.

- **Rapport lisible par la machine** : chaque rapport de flow finit par un bloc invisible d'une ligne, `<!-- revo-flow:bilan {…} -->` : version de revo-flow, projet, date de fin, mode léger, porte (`verte`, `rouge`, `acceptee`, `absente`), porte aveugle (aucune commande n'a concerné de fichier, ou aucun fichier vu), compte des critères (ok, ko, non vérifiables, sans verdict), revue d'architecture, triches, preuves mobile et web (`ok` ou `ratee`), agents, coût.
- **`/revo-flow bilan [n]`** relit les n derniers rapports du projet courant (30 par défaut). Les rapports d'avant la 3.13, sans bloc, sont lus dans leurs sections et rangés sous « avant 3.13 ». Une ligne par flow : date, titre, verdict et ce qui a cloché (« 3 critères non vérifiables, triche ×2, porte aveugle »). **solide** : porte verte, non aveugle, tous les critères ok (aucun en mode léger), architecture conforme ou mode léger, aucune triche ; **fragile** : porte verte sans plus ; **rouge** sinon. Puis les 5 échecs les plus fréquents, avec leur nombre de flows.
- **Score par version (l'éval)** : pour chaque version, le nombre de flows, % solides, % de critères prouvés, % non vérifiables ou sans verdict, triches par flow. La dernière version est comparée à la précédente : « garde » si % solides monte sans que % prouvés baisse, « à revoir » si l'un baisse, « stable » sinon, « trop peu de flows » sous 5 flows.
- **Le goût** : quand tu refuses ou fais refaire un résultat (« non », « refais », « pas comme ça », PR refusée, maquette rejetée), l'orchestrateur appelle l'outil `mcp__revo-flow__gout` (action `noter`) : ce qui a été refusé, pourquoi en une phrase, et la règle « toujours … » ou « jamais … » si elle se dégage. Les secrets sont masqués, chaque texte tronqué à 300 caractères ; un sous-agent ne peut pas l'appeler.
- **Rangement** : dans le store du plugin, à côté des papercuts (`gout:<projet>`, ou `gout:global` avec `portee: global`), 50 au plus chacun. Deux refus pour la même raison (à la casse et à la ponctuation près) sont fusionnés : « vu ×n » monte.
- **Retour aux flows suivants** : au lancement de `/revo-flow`, « Goût de l'utilisateur (refus passés) » entre dans le contexte de l'orchestrateur, 15 entrées au plus, le global puis le projet, les plus vues et les plus récentes d'abord. Sa consigne lui dit de le transmettre aux agents qui produisent du visible (texte, UI, doc).
- **`/revo-flow gout`** liste le goût global et celui du projet ; **`/revo-flow gout clear`** efface celui du projet, ou tout, après confirmation.

### Revue d'architecture

Depuis la v3.2, chaque flow vérifié finit par une **revue d'architecture obligatoire** : le vérificateur juge l'étape **ARCHI** en plus des critères. Le code de la branche (ou de la PR) respecte-t-il l'architecture du projet ? Même sans critère dans le plan, le vérificateur est lancé pour cette revue.

- **Ce qui est jugé** : tout le code de la branche, comparé au point où elle quitte la branche par défaut (`origin/HEAD`, sinon `main`, `master`, `develop`) ; sur la branche par défaut elle-même, le commit de départ du flow. Chaque fichier ajouté ou modifié doit être rangé là où le projet range ses semblables, suivre les conventions de nommage et de couches, et ne rien redéfinir qui existe déjà (types, interfaces, modèles, fonctions, composants, constantes). Ce que la branche ne touche pas n'est pas à juger.
- **Ce que revo-flow prépare** : la base de comparaison, la liste des fichiers de la branche, les documents d'architecture du projet à lire d'abord (`ARCHITECTURE.md`, `docs/architecture.md`, `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`, `README.md`), et des **indices** calculés : un fichier rangé ailleurs que ses semblables (« les fichiers use*.ts du projet sont sous composables/ (12) »), un nom de fichier déjà pris ailleurs, une définition ajoutée qui existe déjà sous le même nom (« interface Panier existe déjà : types/cart.ts:3 »). Ce sont des pistes, que le vérificateur confirme ou écarte en lisant le code (`git ls-files`, `git ls-tree`, `git grep -n -w`, permis en lecture seule).
- **Le verdict** : `ok` avec ce qui a été lu et comparé, `ko` avec chaque problème (fichier, ce qui ne va pas, ce qui existe déjà, où le mettre), ou `non vérifiable`.
- **La porte attend la revue** : une fois la porte verte, la conclusion est refusée tant qu'il n'y a pas de verdict ARCHI (l'orchestrateur reçoit la consigne de lancer le vérificateur). Sur un `ko`, il corrige (lui-même ou en reprenant l'agent concerné), puis relance une revue : un `ko` dont le code a changé depuis exige une nouvelle revue. 3 tentatives, puis la décision revient à vous (**Terminer sans** ou **Une tentative de plus**) ; l'action `exception` de l'outil `verif` marche aussi. Le flow ne se clôt pas tant qu'un vérificateur lancé n'a pas répondu.
- **Affichage** : ligne « architecture » de la section Vérification du panneau (revue attendue, conforme, ko avec sa preuve), section « Architecture » du rapport de flow, champ `archi` du journal.
- **Option `architecture`** (`/config`, oui par défaut) : `non` rend le vérificateur facultatif, comme avant la v3.2.
- **Mode léger** (option `leger`, oui par défaut) : un plan d'un seul agent hors vérificateur, qui déclare 1 ou 2 fichiers (un motif compte pour un) et n'a aucun critère, n'exige pas la revue : la porte suffit. Sans fichier déclaré, le plan n'est pas léger.

### Score CRAP

Depuis la v2.1, la porte juge aussi la **qualité des fonctions que le flow touche**, avec le score CRAP (Savoia et Evans, 2007) : pour chaque fonction, `CRAP = cc² × (1 − cov)³ + cc`, où `cc` est la complexité cyclomatique et `cov` la part de ses lignes couverte par les tests (0 à 1). **Seuil : 30.** Une fonction entièrement couverte vaut sa complexité ; une fonction sans aucun test dépasse 30 dès une complexité de 6.

- **Règle du scout** : seule une fonction **modifiée** par le flow (absente du commit de départ, ou dont le texte a changé) et au-delà du seuil est une erreur **nouvelle**, qui bloque la porte comme un lint rouge. Une fonction identique au commit de départ est **préexistante** : montrée à part, jamais bloquante. Un agent qui touche une fonction doit la laisser simple (complexité ≤ 5) ou la couvrir par un test lié ; celle qu'il ne touche pas n'est pas à lui. La consigne de chaque agent le lui dit.
- **Couverture** : celle des tests liés déjà lancés par la porte, sans lancement de plus. `vitest related`, `jest --findRelatedTests` et `flutter test` reçoivent des flags de couverture qui écrivent dans le dossier de sorties du flow (`<sorties>/couverture`) ; la commande `crap` (outil `qualite`, en dernier) lit ces rapports (istanbul JSON ou lcov), les fonctions des fichiers modifiés (TypeScript, JavaScript, Vue, Dart ; ni tests ni Dart généré) et leur version au commit de départ (`git show`). Le détail par fonction est dans `crap.txt`.
- **Ce qui bloque** : comme le reste de la porte, selon l'option `verif` (`bloquer`, `observer`, `off`) ; pas de mode à part. Le panneau affiche « 2 fonctions modifiées > 30 ».
- **Option `crap`** (`/config`, oui par défaut) : `non` retire la commande `crap` et les flags de couverture, même des commandes déjà confirmées.
- **Limites** : `dart test` pur n'est pas couvert (seul `flutter test` écrit un lcov) ; vitest demande `@vitest/coverage-v8` ou `@vitest/coverage-istanbul` (sans lui, un piège l'annonce à la confirmation et la commande `crap` n'est pas proposée) ; la couverture est celle des **tests liés** seulement, pas de toute la suite ; si les tests n'ont pas tourné ou n'ont écrit aucun rapport, la commande est sautée plutôt que de juger sans couverture ; la complexité est calculée par revo-flow (points de décision comptés dans le texte, sans compilateur) : approximative, mais stable d'un flow à l'autre, ce qui suffit à comparer.

## Agents installés

Depuis la v2.2, revo-flow découvre les agents déjà installés sur ton Claude Code et les propose à l'orchestrateur.

- **Où il cherche** : `.claude/agents/*.md` du projet, `~/.claude/agents/*.md` et le dossier `agents/` des plugins listés dans `~/.claude/plugins/installed_plugins.json`. Les plugins désactivés dans `enabledPlugins` (`~/.claude/settings.json`) sont ignorés, ainsi que les agents `revo-flow:*`.
- **Le catalogue** : injecté au lancement de `/revo-flow`, une ligne par agent (type, source, modèle et effort déclarés, description).
- **Dans le plan** : un sous-agent peut recevoir le type d'un agent du catalogue quand son rôle correspond à ses tâches (un agent de code pour du code, de doc pour de la doc, de test pour des tests). revo-flow lui laisse alors le modèle et l'effort de sa définition ; le modèle du plan ne sert qu'à l'estimation. Sinon, `general-purpose` comme avant.
- **Type inconnu** : un type absent du catalogue fait refuser le plan.
- **Affichage** : le type apparaît dans le plan et dans `plan.md`.
- **Option `agents`** (`/config`, oui par défaut) : `non` : rien n'est lu ni proposé, `general-purpose` comme avant.

## Options (`/config`)

| Option | Défaut | Effet |
| --- | --- | --- |
| `validerPlan` | oui | demande « Lancer » ou « Annuler » avant de lancer les agents ; sans personne à qui demander (`claude -p`), le plan part tout seul |
| `conflits` | `avertir` | fichier déjà modifié par un autre agent encore au travail : `avertir` affiche un toast, `refuser` bloque la modification |
| `notifier` | oui | notification système à la fin d'un flow et quand un agent échoue (un toast si elle ne peut pas partir) |
| `verif` | `bloquer` | vérification des flows : `bloquer` refuse la fin d'un flow tant qu'une erreur nouvelle subsiste (3 tentatives), `observer` vérifie et affiche sans bloquer, `off` ne vérifie pas |
| `crap` | oui | score CRAP dans la porte : une fonction modifiée par le flow au-delà de 30 (complexité × couverture des tests liés) est une erreur nouvelle ; `non` : ni commande `crap`, ni flags de couverture |
| `cache` | oui | brief du cache projet au lancement, extrait de fiche dans le prompt de chaque agent et outil `cache` proposé ; `non` : ni brief, ni extrait, ni outil, la commande `cache` reste et les flows comptent dans la mesure « sans cache » |
| `web` | `extension` | preuve web du vérificateur (v3.0) : `extension` démarre le serveur de dev du projet après confirmation et navigue avec Claude in Chrome ; `devtools` déclare en plus le MCP Chrome DevTools en repli ; `off` : aucune preuve web |
| `mobile` | `appareil` | preuve mobile du vérificateur (v3.1) : `appareil` choisit l'appareil (téléphone branché, sinon émulateur ou simulateur démarré avec sa fenêtre), lance l'app après confirmation et l'observe en direct avec l'outil `mobile` ; `mcp` déclare en plus le MCP mobile-mcp ; `off` : aucune preuve mobile |
| `budget` | `auto` | plafond de coût par flow (v3.6) : `auto` = 2 × l'estimation du plan, 2 € au moins ; un nombre en euros (`15`, `12,5`) ; `off` ou `0` : aucun plafond. Alerte à 80 %, question à 100 % (Arrêter, +50 %, Laisser finir) ; voir « Budget » |
| `papercuts` | oui | papercuts et agent bloqué (v3.7) : outil `papercut` pour les sous-agents, papercuts connus rappelés aux flows suivants, alerte après 3 échecs d'outils de suite ; `non` : rien de tout cela (la réponse finale bornée à 15 lignes reste) ; voir « Papercuts et agent bloqué » |
| `livraison` | oui | livraison (v3.4 GitHub, v3.5 GitLab) : en fin de flow vérifié, propose d'ouvrir la PR ou la MR (brouillon ou prête) ; revo-flow fait branche, commit des fichiers du flow, push nommé et `gh pr create` ou `glab mr create` avec le rapport ; jamais de merge ; `non` : rien n'est proposé |
| `gardeMerge` | oui | garde anti-merge (v3.3) : refuse toute commande de Claude qui fusionnerait une PR ou une MR, armerait l'auto-merge ou pousserait sur la branche par défaut, dans un flow ou non ; `non` : aucune garde |
| `garde` | `avertir` | garde-fous du flow (v3.10) : secrets lus, commandes destructives, écritures hors du dépôt, pendant un flow ; `avertir` signale et laisse passer, `refuser` bloque avec le motif, `off` coupe ; voir « Garde-fous du flow » |
| `architecture` | oui | revue d'architecture obligatoire du vérificateur à la fin de chaque flow vérifié (v3.2) : fichiers au bon endroit, conventions, rien de redéfini ; la porte attend son verdict ; `non` la rend facultative |
| `leger` | oui | mode léger des petites demandes : un plan d'un seul agent (hors vérificateur) qui déclare 1 ou 2 fichiers et n'a aucun critère se contente de la porte, sans revue d'architecture ni vérificateur ; le dialogue de validation et le rapport le disent ; `non` : la revue d'architecture reste exigée à chaque flow vérifié |
| `agents` | oui | catalogue des agents installés (projet, dossier personnel, plugins activés) proposé à l'orchestrateur ; un sous-agent du plan peut en prendre le type, avec son modèle et son effort ; `non` : rien n'est lu ni proposé, `general-purpose` comme avant |
| `coffre` | vide | coffre(s) Obsidian lus par revo-flow (v3.9) : chemins séparés par « ; », `~/` accepté (`~/Obsidian/Cerveau ; ~/Obsidian/Veille`). Vide : intégration éteinte, rien n'est lu ni proposé, comme en 3.8.0 ; voir « Coffre Obsidian » |
| `coffreEcriture` | oui | revo-flow peut noter dans le coffre : une note par flow et l'action `noter` de l'outil ; `non` : coffre en lecture seule. Sans effet si `coffre` est vide |
| `coffreDossier` | `revo-flow/Flows` | dossier des notes de flow, relatif au premier coffre ; un chemin absolu ou qui sort du coffre est remplacé par le défaut. Sans effet si `coffre` est vide |
| `coffreExclus` | vide | dossiers (ou notes) du coffre jamais lus, relatifs au coffre, séparés par « ; » (`Privé ; Journal`) ; `.obsidian`, `.trash`, `.git` et `node_modules` sont toujours exclus. Sans effet si `coffre` est vide |

Sur l'app desktop, `/revo-flow` n'apparaît pas toujours dans le menu `/` : tape la commande en entier, elle fonctionne.

## Ce que revo-flow lance et envoie

revo-flow ne fait aucune requête réseau lui-même et ne collecte aucune donnée d'usage. Ce qu'il garde reste sur la machine, dans `~/.claude/revo-flow/` et dans le store des plugins de Claude Code. Les commandes ci-dessous sont les seules qu'il lance, chacune pour une raison visible :

- **Les vérifications du projet** (lint, typage, tests liés, couverture pour le score CRAP) : les commandes trouvées dans ta CI et ton `package.json`, ou celles que tu confirmes. `/revo-flow doctor` les liste.
- **git, et `gh` ou `glab`** : seulement en fin de flow vérifié, après ta réponse à la question de livraison (branche, commit des fichiers du flow, push nommé, PR). Ils parlent à ton hébergeur Git avec tes propres identifiants. revo-flow ne fusionne jamais.
- **Preuve web** : ton serveur de dev (`npm run dev`…), démarré seulement après ton accord, arrêté en fin de flow. Avec l'option `web` à `devtools`, le vérificateur reçoit aussi le serveur MCP Chrome DevTools (`npx chrome-devtools-mcp@1.14.0`, téléchargé depuis npm).
- **Preuve mobile** : `adb`, l'émulateur Android, `xcrun simctl` et la commande de lancement de l'app (`flutter run`, Expo, React Native), seulement après ton accord ; l'app, et l'émulateur s'il l'a démarré, sont arrêtés à la fin. Avec l'option `mobile` à `mcp`, le vérificateur reçoit aussi `npx @mobilenext/mobile-mcp@1.0.21`.
- **Coffre Obsidian** (facultatif, éteint par défaut) : lu au lancement d'un flow, une note écrite à la fin, seulement dans les dossiers réglés.
- **Claude** : le départage du cache et les sous-agents passent par la connexion de Claude Code au modèle, comme toute autre requête de ta session.

Les hôtes que ces parties peuvent joindre sont déclarés sous `network.hosts` dans `.claude-plugin/plugin.json`.

## Autres agents (Agent Plugins 1.1)

Depuis la 3.19, le dépôt est aussi un plugin [Agent Plugins 1.1](https://agent-plugins.org/specification) (`plugin.json` et `hooks.json` à la racine), pour Codex, Antigravity, GitHub Copilot, Kiro et les autres hôtes compatibles. Un seul hook portable y tourne : au démarrage de la session (`SessionStart`), il rappelle à l'agent les commandes de lint, de types et de tests du projet, à lancer avant de dire qu'un travail est fini. Projets reconnus : `package.json` (npm, pnpm, yarn, bun), Flutter, Rust, Go, Deno. Il lui faut Node ; projet inconnu ou erreur, il ne rend rien et la session démarre normalement.

Le flow complet (plan, sous-agents, porte, PR) et les gardes restent dans Claude Code, qui ignore ces deux fichiers. Les écarts entre les hooks Agent Plugins et ceux de Claude Code sont dans [docs/agent-plugins.md](docs/agent-plugins.md).

## Développement

```
claude plugin validate .
claude plugin test .
```

Les tests vivent dans `tests/`, à la racine, en miroir de `hooks/` : c'est ce que prévoit le `tsconfig.json` que Claude Code écrit pour le mod (`hooks`, `types`, `tests`).

### Arborescence

```
revo-flow/
├── .claude-plugin/
│   ├── plugin.json        manifeste (version, options)
│   ├── marketplace.json   pour /plugin install
│   └── types/             écrit par Claude Code au chargement (ignoré par git)
├── hooks/                 le code du mod, chargé par le moteur
│   ├── hooks.json         désigne le module d'entrée
│   ├── register.tsx       entrée : commande /revo-flow, outils plan, step, cache, verif, papercut et gout, suivi des agents
│   ├── doctor.ts          /revo-flow doctor : ce que le mod a détecté et fera sur le projet
│   ├── version-claude.ts  version de Claude Code conseillée (v3.18) : comparaison et conseil
│   ├── rapport.ts         le rapport de flow en markdown
│   ├── reprise.ts         reprise d'un flow après redémarrage : instantané, flow restauré, question
│   ├── budget.ts          budget par flow : estimation, plafond, alerte et question
│   ├── livraison.ts       livraison en fin de flow : forge, branche, message de commit, fichiers du flow, question, gh pr create
│   ├── papercut.ts        papercuts et trajectoire : fiche, fusion, rappel aux flows suivants, détection d'un agent bloqué, réponse bornée
│   ├── bilan.ts           bilan des flows (v3.13) : bloc revo-flow:bilan, lecture des rapports, verdicts, échecs récurrents, score par version
│   ├── gout.ts            goût de l'utilisateur (v3.13) : fiche d'un refus, fusion, brief de l'orchestrateur
│   ├── images.ts          images jointes (v3.18) : lecture de leur chemin dans la transcription, bloc des agents
│   ├── coffre.ts          coffre Obsidian (v3.9), module pur : réglages, lecture d'une note, index, recherche, brief, extrait par agent, lecture par parties
│   ├── coffre-note.ts     note de flow du coffre : rendu, nom unique, liens, hub « Flows revo-flow », lecture de noter
│   ├── secrets.ts         masque des secrets, appliqué à tout ce qui sort du coffre ou y entre
│   ├── flux/              entrées-sorties (journal, livraison, papercuts, goût, bilan, reprise, coffre) à travers un contexte passé par register.tsx : jamais de `$` ici
│   │   ├── coffre-io.ts       parcours borné du disque, index en mémoire, brief, extrait, outil coffre, toast unique
│   │   ├── images-io.ts       images de la demande et des messages, copiées dans le dossier de la session
│   │   └── coffre-note-io.ts  écriture de la note de flow et du hub après la porte
│   ├── merge.ts           garde anti-merge : lecture de la commande shell, refus du merge et du push sur la branche par défaut
│   ├── lib.ts             logique pure du flow : plan, tâches, progression, consignes, coûts
│   ├── ui/
│   │   ├── views.tsx      panneau et bande (terminal, desktop, mobile)
│   │   └── art.ts         les dessins SVG
│   ├── agents/
│   │   └── catalogue.ts   découverte des agents installés, catalogue pour l'orchestrateur
│   ├── cache/
│   │   ├── graph.ts       graphe du cache, module pur
│   │   └── store.ts       disque et git du cache
│   └── verif/             le flow vérifié : détection, portée, lecture des sorties, base, rapport, exécution, garde-fous
│       ├── crap.ts        score CRAP : fonctions et complexité, lecture de la couverture, règle du scout
│       ├── web.ts         preuve web : détection du serveur de dev, URL, port, filtre des outils navigateur, captures, consigne du vérificateur
│       └── mobile.ts      preuve mobile : détection de l'app (Flutter, Expo, React Native), appareils, commandes de lancement et d'observation, consigne du vérificateur
├── tests/                 lancés par claude plugin test .
│   ├── flow.test.ts
│   ├── plan.test.ts       plan ordonné : apres, fichiers, périmètre
│   ├── budget.test.ts
│   ├── doctor.test.ts
│   ├── version-claude.test.ts
│   ├── rapport.test.ts
│   ├── papercut.test.ts   papercuts, trajectoire, consignes
│   ├── bilan.test.ts      lecture des rapports (anciens et avec bloc), verdicts, score par version, /revo-flow bilan
│   ├── gout.test.ts       goût : validation, fusion, brief, outil et commande gout
│   ├── coffre*.test.ts    coffre Obsidian : coffre, coffre-note, coffre-flow, coffre-note-flow
│   ├── images*.test.ts    images jointes : lecture, blocs, demande et messages pendant un flow
│   ├── secrets.test.ts    masque des secrets
│   ├── agents/            catalogue.test.ts
│   ├── cache/             graph.test.ts, store.test.ts
│   ├── verif/             coeur.test.ts, garde.test.ts, crap.test.ts, web.test.ts, web-flow.test.ts, mobile.test.ts, mobile-flow.test.ts
│   ├── ui/                verif.test.ts
│   └── helpers/os.ts      les deux machines simulées (Windows, macOS)
├── types/                 contrats : état du mod (index.d.ts), graphe du cache (cache.d.ts), vérification (verif.d.ts), agents installés (agents.d.ts), coffre Obsidian (coffre.d.ts)
├── docs/rd-graphe-cache/  conception et R&D du cache
├── docs/rd-v2/            conception et R&D du flow vérifié
├── docs/rd-v3/            R&D v3 : doctor, rapport, reprise, publication
├── docs/rd-v4/            étude v4 et décisions de livraison (v3.6)
└── tsconfig.json
```
