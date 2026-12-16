// La version de Claude Code conseillée (v3.18) : revo-flow marche sur les précédentes, mais des défauts de Claude Code y gênent un flow.
// Module PUR : la version vient de $.session.version(), lue dans register.tsx.

/** La plus petite version sans ces défauts. À relever quand une version corrige un défaut qui touche les flows. */
export const CLAUDE_CONSEILLE = '2.1.349'

/** Les défauts corrigés, par version, tels que le changelog de Claude Code les décrit : seuls ceux que la version installée a encore sont cités. */
const DEFAUTS: { corrige: string; texte: string }[] = [
  { corrige: '2.1.348', texte: 'un commit lent dont le hook échoue peut effacer les modifications suivantes' },
  { corrige: '2.1.349', texte: 'un sous-agent peut perdre une très longue consigne' },
  { corrige: '2.1.349', texte: 'un sous-agent ne peut pas arrêter les agents de fond qu’il a lancés' },
]

/** Les trois nombres d'une version (« 2.1.349-dev… » compris) ; undefined si elle n'en a pas la forme. */
function nombres(v: string | undefined): number[] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v?.trim() ?? '')
  return m ? m.slice(1).map(Number) : undefined
}

/** La version `v` est-elle plus ancienne que `ref` ? Une version illisible ne l'est jamais : pas de faux conseil. */
export function plusAncienne(v: string | undefined, ref: string): boolean {
  const a = nombres(v)
  const b = nombres(ref)
  if (!a || !b) return false
  const i = a.findIndex((n, k) => n !== b[k])
  return i >= 0 && a[i]! < b[i]!
}

/** Le conseil pour une version trop ancienne : laquelle prendre, comment, et ce qu'elle corrige ; undefined si elle convient. */
export function conseilClaude(version: string | undefined): string | undefined {
  if (!plusAncienne(version, CLAUDE_CONSEILLE)) return undefined
  const defauts = DEFAUTS.filter(d => plusAncienne(version, d.corrige)).map(d => d.texte)
  return `${version}, ${CLAUDE_CONSEILLE} ou plus conseillée (claude update) : avant, ${defauts.join(' ; ')}`
}
