# revo-flow : consignes pour Claude

## Contexte du mainteneur (Obsidian)

Au début de chaque demande, si `~/Obsidian/Cerveau` existe sur la machine (jamais en CI ni chez un contributeur qui n'a pas ce coffre), si l'agent `cerveau-lilian` existe (`~/.claude/agents/cerveau-lilian.md`), le lancer d'abord, en éclaireur en lecture seule avant le plan, avec la demande : il rend le contexte utile, à la place de ta propre lecture. À la fin d'un flow, le rappeler en mode noter pour y écrire ce qui doit durer. Sans lui, repli : lire directement, avant de répondre ou de planifier :

- `Cerveau/Moi/Guide pour répondre à Lilian.md`, déjà chargé par `~/.claude/CLAUDE.md`.
- `Cerveau/revo-flow/revo-flow.md`, puis les notes liées au sujet. Pour l'intégration Obsidian : `Intégration Obsidian.md` et `US intégration Obsidian.md`.
- Pour toute amélioration, feature ou réglage : `~/Obsidian/Veille/Pistes/Pistes revo-flow.md` et `Pistes workflow Claude Code.md`, puis les trouvailles liées. Citer celles qui fondent la proposition.

Le code et le README priment sur le coffre. En cas d'écart, la note du coffre est à corriger. Une décision ou un piège durable sorti d'un flow va dans la note du Cerveau concernée, au format de `Cerveau/_Conventions.md`, sans secret ni e-mail.
