// Le goût de l'utilisateur (v3.13) : ce qu'il a refusé ou fait refaire, avec une phrase sur le pourquoi, gardé par projet et en global,
// dédoublonné, et rappelé à l'orchestrateur au lancement d'un flow pour qu'il le transmette aux agents qui produisent du visible.
// Pur : des textes et des listes, aucun accès disque ni processus ; rien ne lève, une entrée bizarre rend une valeur sûre.
import { masqueSecrets } from './secrets'

export type GoutPortee = 'projet' | 'global'

export type Gout = {
  /** « gt- » et 8 caractères dérivés de goutKey : même clé, même id. */
  id: string
  /** Ce qui a été refusé (300 caractères au plus, comme les champs suivants). */
  refus: string
  /** Pourquoi, en une phrase : c'est elle qui sert aux flows suivants. */
  pourquoi: string
  /** La règle qui s'en dégage : « toujours … » ou « jamais … ». */
  regle?: string
  /** projet : ce dépôt seulement ; global : tous les projets. */
  portee: GoutPortee
  /** Le titre du flow, '' hors flow. */
  flow: string
  /** Date ISO. */
  le: string
  /** Nombre de refus fusionnés (1 au départ). */
  vu: number
}

/** Au plus ce nombre de goûts par projet, et autant en global : les plus anciens tombent. */
export const GOUTS_MAX = 50
/** Au plus ce nombre de goûts dans le brief de l'orchestrateur. */
export const GOUT_BRIEF_MAX = 15

const CHAMP_MAX = 300
const CLE_MAX = 120
const REGLE = /^(toujours|jamais)\b/i
const PORTEES: readonly GoutPortee[] = ['projet', 'global']

/** Un texte optionnel : rogné, secrets masqués, tronqué à 300 caractères avec « … » ; undefined si ce n'est pas une chaîne ou si elle est vide. */
function champ(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = masqueSecrets(v.trim()).replace(/\s+/g, ' ')
  if (!t) return undefined
  return t.length > CHAMP_MAX ? `${t.slice(0, CHAMP_MAX - 1).trimEnd()}…` : t
}

const objet = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const porteeDe = (v: unknown): GoutPortee => PORTEES.find(p => p === v) ?? 'projet'

/** Ce qui fait la clé d'un goût. */
type GoutCle = { portee: GoutPortee; pourquoi: string }

/** Le texte réduit à ce qui compte pour reconnaître le même goût : minuscules, ponctuation effacée, espaces repliés. */
const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, CLE_MAX)

/** La clé de dédoublonnage : la portée et le pourquoi normalisé ; le refus et la règle peuvent changer d'une fois sur l'autre. */
export function goutKey(g: GoutCle): string {
  return `${g?.portee ?? ''}|${normalise(String(g?.pourquoi ?? ''))}`
}

/** « gt- » et 8 caractères hexadécimaux (FNV-1a) de la clé : stable, sans dépendance. */
function goutId(g: GoutCle): string {
  let h = 0x811c9dc5
  for (const c of goutKey(g)) {
    h ^= c.codePointAt(0) ?? 0
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `gt-${h.toString(16).padStart(8, '0')}`
}

/** Le goût construit à partir de champs déjà validés. */
function construit(f: { refus: string; pourquoi: string; regle?: string | undefined; portee: GoutPortee }, ctx: { flow: string; le: string }): Gout {
  return { id: goutId(f), refus: f.refus, pourquoi: f.pourquoi, ...(f.regle ? { regle: f.regle } : {}), portee: f.portee, flow: String(ctx?.flow ?? ''), le: String(ctx?.le ?? ''), vu: 1 }
}

const ERREUR_OBLIGATOIRES = 'revo-flow gout : « refus » (ce qui a été refusé) et « pourquoi » (une phrase) sont obligatoires.'
const ERREUR_REGLE = 'revo-flow gout : « regle » commence par « toujours » ou « jamais » (« jamais de dégradé sur les boutons ») ; sinon, laisse-la vide.'

/** L'erreur des champs reçus : refus ou pourquoi manquant, règle qui ne commence ni par « toujours » ni par « jamais » ; undefined sinon. */
function erreurDe(f: { refus?: string; pourquoi?: string; regle?: string }): string | undefined {
  if (!f.refus || !f.pourquoi) return ERREUR_OBLIGATOIRES
  return f.regle && !REGLE.test(f.regle) ? ERREUR_REGLE : undefined
}

/**
 * Valide ce que l'orchestrateur envoie à l'outil gout : refus et pourquoi obligatoires, regle facultative mais qui commence par
 * « toujours » ou « jamais », portee projet par défaut ; secrets masqués, textes tronqués à 300 caractères. L'erreur est écrite pour le modèle.
 */
export function parseGout(input: unknown, ctx: { flow: string; le: string }): { gout: Gout } | { error: string } {
  const i = objet(input)
  const f = { refus: champ(i.refus), pourquoi: champ(i.pourquoi), regle: champ(i.regle) }
  const error = erreurDe(f)
  if (error) return { error }
  return { gout: construit({ refus: f.refus!, pourquoi: f.pourquoi!, regle: f.regle, portee: porteeDe(i.portee) }, ctx) }
}

/** La fusion d'un goût revu : vu + 1, le refus, la date et le flow du nouveau, sa règle s'il en apporte une. */
function fusion(old: Gout, g: Gout): Gout {
  return { ...old, refus: g.refus, le: g.le, flow: g.flow, vu: old.vu + 1, ...(g.regle ? { regle: g.regle } : {}) }
}

/** Ajoute un goût : même clé, fusion ; sinon ajout. L'entrée passe en tête ; la liste garde GOUTS_MAX entrées, les plus anciennes tombent. */
export function addGout(list: readonly Gout[], g: Gout): { list: Gout[]; nouveau: boolean; vu: number } {
  const l = Array.isArray(list) ? list : []
  const old = l.find(x => goutKey(x) === goutKey(g))
  const tete = old ? fusion(old, g) : { ...g, vu: 1 }
  return { list: [tete, ...l.filter(x => x !== old)].slice(0, GOUTS_MAX), nouveau: !old, vu: tete.vu }
}

const vuDe = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : 1)
const estTexte = (v: unknown): v is string => typeof v === 'string'

/** Un objet du store qui a tout ce qu'un goût demande. */
function valide(o: Record<string, unknown>, f: { refus?: string; pourquoi?: string }): boolean {
  return Boolean(f.refus && f.pourquoi && typeof o.id === 'string' && estTexte(o.flow) && estTexte(o.le))
}

/** Un goût relu du store, ou undefined s'il est invalide. */
function goutLu(x: unknown): Gout | undefined {
  const o = objet(x)
  const f = { refus: champ(o.refus), pourquoi: champ(o.pourquoi), regle: champ(o.regle) }
  if (!valide(o, f)) return undefined
  const ctx = { flow: o.flow as string, le: o.le as string }
  return { ...construit({ refus: f.refus!, pourquoi: f.pourquoi!, regle: f.regle, portee: porteeDe(o.portee) }, ctx), id: o.id as string, vu: vuDe(o.vu) }
}

/** Relit ce que le store a gardé : seuls les objets valides sont rendus, tout le reste (ou autre chose qu'un tableau) donne []. */
export function readGouts(v: unknown): Gout[] {
  return Array.isArray(v) ? v.map(goutLu).filter((g): g is Gout => g !== undefined) : []
}

/** Les plus vus d'abord, puis les plus récents (date ISO : l'ordre des chaînes est l'ordre du temps). */
const parImportance = (a: Gout, b: Gout): number => b.vu - a.vu || (a.le < b.le ? 1 : a.le > b.le ? -1 : 0)
const tries = (l: readonly Gout[]) => [...(Array.isArray(l) ? l : [])].sort(parImportance)

/** Une ligne du brief : la règle et le pourquoi, puis ce qui a été refusé, combien de fois, et « tous projets » en global. */
function ligneBrief(g: Gout): string {
  const marques = [`refusé : ${g.refus}`, ...(g.vu > 1 ? [`×${g.vu}`] : []), ...(g.portee === 'global' ? ['tous projets'] : [])]
  return `- ${g.regle ? `${g.regle} : ` : ''}${g.pourquoi} (${marques.join(' ; ')})`
}

/** La consigne qui suit le goût dans le brief : le transmettre, et noter chaque nouveau refus. */
export const GOUT_RAPPEL =
  'Transmets ce goût aux agents qui produisent du visible (texte, UI, doc) ; à chaque nouveau refus de l’utilisateur, note-le avec mcp__revo-flow__gout.'

/**
 * Le brief de l'orchestrateur : « ## Goût de l'utilisateur (refus passés) », le global puis le projet, chacun des plus vus et plus
 * récents aux autres, `max` au plus (15). Vide sans goût.
 */
export function goutBrief(globaux: readonly Gout[], projet: readonly Gout[], max = GOUT_BRIEF_MAX): string {
  const gardes = [...tries(globaux), ...tries(projet)].slice(0, Math.max(0, Math.floor(max)))
  if (!gardes.length) return ''
  return ['## Goût de l’utilisateur (refus passés)', ...gardes.map(ligneBrief), GOUT_RAPPEL].join('\n')
}

const pluriel = (n: number) => `${n} goût${n > 1 ? 's' : ''}`

/** Un goût pour /revo-flow gout : id et portée, règle, pourquoi, refus, vu et date. */
function goutBloc(g: Gout): string {
  return [
    `- ${g.id} · ${g.portee}`,
    ...(g.regle ? [`  règle : ${g.regle}`] : []),
    `  pourquoi : ${g.pourquoi}`,
    `  refusé : ${g.refus}`,
    `  vu ×${g.vu} · ${g.le.slice(0, 10)}${g.flow ? ` · ${g.flow}` : ''}`,
  ].join('\n')
}

/** Une partie de la liste : son titre et ses blocs, rien si elle est vide. */
const partie = (titre: string, l: readonly Gout[]): string[] => (l.length ? ['', `${titre} (${pluriel(l.length)}) :`, ...tries(l).map(goutBloc)] : [])

/** Le texte de /revo-flow gout : le compte, puis le global et le projet ; « aucun refus noté » sans rien. */
export function goutListText(globaux: readonly Gout[], projet: readonly Gout[], nom: string): string {
  const n = globaux.length + projet.length
  if (!n) return `revo-flow gout · ${nom} : aucun refus noté.`
  return [`revo-flow gout · ${nom} : ${pluriel(n)}`, ...partie('Tous projets', globaux), ...partie(`Projet ${nom}`, projet)].join('\n')
}
