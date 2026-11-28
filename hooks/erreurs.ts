// Le journal des erreurs avalées : les `.catch(() => undefined)` de revo-flow ne laissent plus l'erreur disparaître, elle est notée ici
// et /revo-flow doctor la montre. Module PUR : aucun accès à `$`, rien ne lève ; la liste elle-même vit dans register.tsx.

/** Une erreur avalée : où (un nom court, « livraison.rapport »), le message sur une ligne, la dernière fois, et combien de fois. */
export type ErreurAvalee = { ou: string; message: string; le: string; vu: number }

/** Au plus tant d'erreurs distinctes gardées, les plus récentes. */
export const ERREURS_MAX = 50
/** Un message tient sur une ligne d'au plus tant de caractères. */
export const MESSAGE_MAX = 200
/** Les sources qui tournent en boucle (le suivi des agents, toutes les 3 s) : une seule entrée chacune, quel que soit le message. */
export const PAR_SOURCE: ReadonlySet<string> = new Set(['agents.suivi'])

/**
 * Ce que revo-flow donne à `.catch(...)` pour garder la trace d'une erreur sans changer ce qui est rendu : `avale('ou')` rend undefined,
 * `avale('ou', repli)` rend `repli`. Les modules du flow le reçoivent dans leurs accès (cx), jamais `$`.
 */
export type Avale = <T = undefined>(ou: string, repli?: T) => (err: unknown) => T

/** Le message d'une erreur quelconque (Error, texte, objet, rien) : première ligne non vide, espaces réduits, coupée à MESSAGE_MAX. */
export function messageDe(err: unknown): string {
  let brut: string
  try {
    brut = err instanceof Error ? err.message : typeof err === 'string' ? err : String(JSON.stringify(err))
  } catch {
    brut = 'erreur illisible'
  }
  const ligne = String(brut).split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
  return ligne.length > MESSAGE_MAX ? `${ligne.slice(0, MESSAGE_MAX - 1)}…` : ligne || 'erreur sans message'
}

/** Une erreur avalée prête à noter : `ou` et message normalisés, `le` donné par l'appelant (une date ISO), vue une fois. */
export const faitErreur = (ou: string, err: unknown, le: string): ErreurAvalee => ({ ou: String(ou).trim() || '?', message: messageDe(err), le, vu: 1 })

/** Une entrée rendue sûre : chaînes, message coupé, `vu` entier d'au moins 1 ; undefined si ce n'est pas une erreur. */
function sure(e: unknown): ErreurAvalee | undefined {
  if (typeof e !== 'object' || e === null) return undefined
  const x = e as Partial<Record<keyof ErreurAvalee, unknown>>
  const vu = typeof x.vu === 'number' && Number.isFinite(x.vu) ? Math.max(1, Math.floor(x.vu)) : 1
  return { ou: String(x.ou ?? '?').trim() || '?', message: messageDe(x.message ?? ''), le: String(x.le ?? ''), vu }
}

/**
 * Ajoute `e` à la liste (rendue neuve, l'ancienne n'est pas touchée), les plus anciennes d'abord : une erreur déjà vue (même `ou`, même
 * message) n'est pas redoublée, son compteur monte, sa date est mise à jour et elle devient la plus récente. Bornée à ERREURS_MAX.
 */
export function noteErreur(list: ErreurAvalee[], e: ErreurAvalee): ErreurAvalee[] {
  const n = sure(e)
  const base = readErreurs(list)
  if (!n) return base
  // Une source périodique (PAR_SOURCE) n'a qu'une entrée, avec son dernier message : elle ne chasse pas les autres erreurs.
  const deja = base.find(x => x.ou === n.ou && (x.message === n.message || PAR_SOURCE.has(n.ou)))
  const fusion = deja ? { ...n, vu: deja.vu + n.vu } : n
  return [...base.filter(x => x !== deja), fusion].slice(-ERREURS_MAX)
}

/** Le journal relu du store (ou une liste quelconque) : les entrées sûres seulement, les ERREURS_MAX plus récentes ; [] si ce n'est pas une liste. */
export function readErreurs(v: unknown): ErreurAvalee[] {
  return (Array.isArray(v) ? v : [])
    .map(sure)
    .filter((x): x is ErreurAvalee => x !== undefined)
    .slice(-ERREURS_MAX)
}

/** La date « 2026-11-28 14:05 » d'une date ISO ; le texte tel quel s'il n'en a pas la forme. */
const dateCourte = (le: string) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(le) ? `${le.slice(0, 10)} ${le.slice(11, 16)}` : le)

/** Les lignes de doctor, les plus récentes d'abord, au plus `max` : « ou : message (×vu, date) ». Vide s'il n'y a rien. */
export function erreursDoctor(list: ErreurAvalee[], max = 10): string[] {
  const n = Math.floor(max)
  if (!(n > 0)) return []
  const base = (Array.isArray(list) ? list : []).map(sure).filter((x): x is ErreurAvalee => x !== undefined)
  return base
    .slice(-n)
    .reverse()
    .map(x => `${x.ou} : ${x.message} (×${x.vu}${x.le ? `, ${dateCourte(x.le)}` : ''})`)
}
