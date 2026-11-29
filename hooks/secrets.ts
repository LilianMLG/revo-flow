// Le masque des secrets (v3.9) : tout texte écrit dans le coffre ou servi au modèle depuis le coffre y passe.
// Module PUR : un texte en entrée, le même texte sans secrets en sortie ; rien ne lève.

/** Ce qui remplace un secret. */
export const MASQUE = '[masqué]'

/** Les mots qui annoncent un secret, suivis de « = » ou « : » et d'une valeur ; « GITHUB_TOKEN », « api_key », « secret-key » aussi. */
const CLE = String.raw`(?<![\p{L}\p{N}])(?:[\p{L}\p{N}]+[_-])*(?:password|passwd|mot de passe|mdp|token|secret|api[_-]?key|access[_-]?key)(?:[_-][\p{L}\p{N}_-]*)?`
const VALEUR = String.raw`(?:"[^"\n]*"|'[^'\n]*'|[^\s"']\S*)`

type Motif = { nom: string; re: RegExp; remplace: (m: string, ...g: string[]) => string }

const tout = (): string => MASQUE
/** Garde l'annonce (« password = ») et masque la valeur. */
const valeur = (_m: string, avant: string): string => avant + MASQUE

/** Les familles de secrets, dans l'ordre d'application : les blocs et les URL avant les adresses e-mail, les jetons avant les affectations. */
export const MOTIFS_SECRETS: readonly Motif[] = [
  { nom: 'clé privée', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, remplace: tout },
  { nom: 'URL Postgres', re: /\bpostgres(?:ql)?:\/\/[^\s"'<>)\]]+/gi, remplace: tout },
  { nom: 'URL avec identifiants', re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@"'<>]+:[^\s/@"'<>]*@/gi, remplace: (_m, schema: string) => schema + MASQUE + '@' },
  { nom: 'clé Anthropic', re: /\bsk-ant-[\w-]{8,}/g, remplace: tout },
  { nom: 'clé secrète Supabase', re: /\bsb_secret_[\w-]{8,}/g, remplace: tout },
  { nom: 'jeton Supabase', re: /\bsbp_[\w]{16,}/g, remplace: tout },
  { nom: 'JWT', re: /\beyJ[\w-]{10,}(?:\.[\w-]+){0,2}/g, remplace: tout },
  { nom: 'jeton GitHub', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,})/g, remplace: tout },
  { nom: 'clé AWS', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, remplace: tout },
  // « = » masque toute valeur ; « : » seulement une valeur seule en fin de ligne, sinon « Le token : il expire vite » serait masqué.
  { nom: 'affectation', re: new RegExp('(' + CLE + String.raw`\s*(?<![=!<>])=(?!=)\s*)` + VALEUR, 'giu'), remplace: valeur },
  { nom: 'deux-points', re: new RegExp('(' + CLE + String.raw`\s*:\s*)(?![\d\s.,]+$)` + VALEUR + String.raw`(?=[ \t\r]*$)`, 'gimu'), remplace: valeur },
  { nom: 'adresse e-mail', re: /(?<![\w.%+-])[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, remplace: tout },
]

/**
 * Le texte, chaque secret remplacé par « [masqué] » : clés Anthropic (sk-ant-), Supabase (sb_secret_, sbp_), JWT (eyJ…), jetons GitHub
 * (gh[pousr]_, github_pat_), clés AWS (AKIA, ASIA), blocs de clé privée, URL postgres:// entières, identifiants d'une URL (user:pass@),
 * « password | mot de passe | mdp | token | secret | api_key = valeur » (avec « : », seulement une valeur seule en fin de ligne), adresses e-mail.
 * Idempotent ; un non-texte devient un texte.
 */
export function masqueSecrets(texte: string): string {
  return MOTIFS_SECRETS.reduce((t, m) => t.replace(m.re, m.remplace as (s: string, ...g: string[]) => string), String(texte ?? ''))
}
