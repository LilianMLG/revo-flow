// Les petits utilitaires de texte et de chemin partagés par register.tsx, la porte (verif/porte-base.ts) et les modules du flow
// (cache/flux.ts, flux/*). Purs, sans `$`.

/** Le message d'une erreur, coupé à 300 caractères. */
export const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300)
/** Une chaîne rognée ; '' pour tout le reste. */
export const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
/** Les chaînes non vides d'un tableau, rognées ; [] pour tout le reste. */
export const texts = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : [])
/** « 1 fichier », « 3 fichiers ». */
export const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`

/** Un chemin rendu relatif à la racine du projet (séparateurs « / ») ; rien s'il est ailleurs. */
export function relTo(root: string, path: string): string | undefined {
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '')
  const r = norm(root)
  const p = norm(path)
  if (!p) return undefined
  if (r && p.toLowerCase().startsWith(`${r.toLowerCase()}/`)) return p.slice(r.length + 1)
  if (!/^([a-z]:)?\//i.test(p)) return p.replace(/^\.\//, '')
  return undefined
}
