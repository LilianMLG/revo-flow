// Le coffre Obsidian, côté entrées-sorties (hooks/flux/coffre-io.ts) : parcours borné, exclusions, plafonds, coupure, coffre absent.
// Un disque en mémoire derrière un Io factice (sans moteur), sur les deux machines que simulent les tests (Windows et macOS).
import { expect, test } from 'claude-code/testing'

import { COFFRE_NOTES_MAX } from '../hooks/coffre'
import { COFFRE_TOOL } from '../hooks/coffre'
import { CACHE_TOOL, PAPERCUT_TOOL } from '../hooks/lib'
import { agentCoffre, chargeCoffre, chargeCoffres, coffreDoctor, coffreTool, creeCoffreEtat, horsTrajectoire, startCoffre, suiviDe, type CoffreCx } from '../hooks/flux/coffre-io'
import { normalizePath, type Io } from '../hooks/cache/store'
import type { CoffreOptions } from '../types/coffre'
import { OSES, diskKey, native, type Os } from './helpers/os'

type Fichier = string | { text: string; size?: number; mtimeMs?: number }

/** Un disque en mémoire (chemins relatifs au coffre) et tout ce que le coffre lui demande. */
function monde(os: Os, fichiers: Record<string, Fichier>, pas = 0) {
  const racine = normalizePath(native(os, 'Obsidian', 'Cerveau'))
  const disque = new Map<string, { text: string; size: number; mtimeMs: number }>()
  const m = {
    racine,
    acces: 0,
    homes: 0,
    lus: [] as string[],
    toasts: [] as string[],
    avalees: [] as string[],
    t: 1_000_000,
    ecris(rel: string, f: Fichier) {
      const o = typeof f === 'string' ? { text: f } : f
      disque.set(diskKey(`${racine}/${rel}`), { text: o.text, size: o.size ?? o.text.length, mtimeMs: o.mtimeMs ?? 5000 })
    },
  }
  for (const [rel, f] of Object.entries(fichiers)) m.ecris(rel, f)
  const dossier = (d: string) => [...disque.keys()].some(k => k.startsWith(d + '/'))
  const absent = (p: string) => Promise.reject(new Error(`ENOENT ${p}`))
  const io = {
    fs: {
      read: (p: string) => {
        m.acces++
        m.lus.push(diskKey(p))
        const f = disque.get(diskKey(p))
        return f ? Promise.resolve(f.text) : absent(p)
      },
      stat: (p: string) => {
        m.acces++
        const k = diskKey(p)
        const f = disque.get(k)
        if (f) return Promise.resolve({ kind: 'file', size: f.size, mtimeMs: f.mtimeMs, isLink: false })
        return dossier(k) ? Promise.resolve({ kind: 'dir', size: 0, mtimeMs: 0, isLink: false }) : absent(p)
      },
      list: (p: string) => {
        m.acces++
        const d = diskKey(p)
        if (!dossier(d)) return absent(p)
        const vus = new Map<string, 'file' | 'dir'>()
        for (const k of disque.keys()) if (k.startsWith(d + '/')) vus.set(k.slice(d.length + 1).split('/')[0]!, k.slice(d.length + 1).includes('/') ? 'dir' : 'file')
        return Promise.resolve([...vus].map(([name, kind]) => ({ name, kind, size: disque.get(`${d}/${name}`)?.size ?? 0, mtimeMs: disque.get(`${d}/${name}`)?.mtimeMs ?? 0, isLink: false })))
      },
    },
    now: () => Promise.resolve((m.t += pas)),
    home: () => {
      m.homes++
      return Promise.resolve(os.home)
    },
  } as unknown as Io
  const cx = {
    coffre: creeCoffreEtat(),
    io,
    opts: { coffre: { chemins: [racine], ecriture: true, dossier: 'revo-flow/Flows', exclus: ['Archives'] } },
    project: () => Promise.resolve('Router'),
    flow: () => Promise.resolve(null),
    toast: (t: string) => void m.toasts.push(t),
    avale: (ou: string) => () => {
      m.avalees.push(ou)
      return undefined
    },
  } as unknown as CoffreCx
  return { ...m, cx }
}

const NON = '---\nrevo-flow: non\n---\nsecret'
const PRIVE = '---\ntags: [prive]\n---\nperso'
const options = (chemins: string[], exclus: string[] = []): CoffreOptions => ({ chemins, ecriture: true, dossier: 'revo-flow/Flows', exclus })
const chemins = (i?: { notes: { chemin: string }[] }) => i?.notes.map(n => n.chemin).sort()

for (const os of OSES) {
  test(`exclusions d'office, coffreExclus, modèles, revo-flow: non et prive (${os.nom})`, async () => {
    const w = monde(os, {
      'Accueil.md': 'Bonjour',
      'Notes/a.md': '# A',
      'Notes/image.png': 'png',
      'Archives/vieux.md': 'vieux',
      'Archives 2020/ok.md': 'ok',
      'Modèles/modele.md': 'modèle',
      '.obsidian/templates.json': '{"folder":"Modèles"}',
      '.obsidian/config.md': 'cfg',
      '.trash/t.md': 'corbeille',
      '.git/g.md': 'git',
      'node_modules/p/lisez.md': 'npm',
      'Prive/non.md': NON,
      'tag.md': PRIVE,
    })
    const index = await chargeCoffre(w.cx, w.racine, ['Archives'])
    expect(chemins(index)).toEqual(['Accueil.md', 'Archives 2020/ok.md', 'Notes/a.md'])
    expect(index?.coffre).toBe('Cerveau')
    expect(index?.tronque).toBe(false)
    expect(w.toasts).toEqual([])
  })

  test(`plafond de 3 000 notes et de 256 Kio (${os.nom})`, async () => {
    const fichiers: Record<string, Fichier> = { 'enorme.md': { text: 'x', size: 300 * 1024 } }
    for (let i = 0; i < COFFRE_NOTES_MAX + 5; i++) fichiers[`n/${i}.md`] = 'note'
    const w = monde(os, fichiers)
    const index = await chargeCoffre(w.cx, w.racine, [])
    expect(index?.notes.length).toBe(COFFRE_NOTES_MAX)
    expect(index?.tronque).toBe(true)
    expect(w.lus.some(p => p.endsWith('enorme.md'))).toBe(false)
    const petit = monde(os, { 'enorme.md': { text: 'x', size: 300 * 1024 }, 'a.md': 'a' })
    const sans = await chargeCoffre(petit.cx, petit.racine, [])
    expect(chemins(sans)).toEqual(['a.md'])
    expect(sans?.tronque).toBe(false)
  })

  test(`parcours coupé à 2 s : index partiel, tronqué, non gardé (${os.nom})`, async () => {
    const fichiers: Record<string, Fichier> = {}
    for (let i = 0; i < 30; i++) fichiers[`d${i}/n.md`] = 'note'
    const w = monde(os, fichiers, 600)
    const index = await chargeCoffre(w.cx, w.racine, [])
    expect(index?.tronque).toBe(true)
    expect((index?.notes.length ?? 99) < 30).toBe(true)
    expect(w.cx.coffre.index.size).toBe(0)
    expect(w.toasts).toEqual([])
  })

  test(`coffre introuvable ou pas un dossier : un seul toast, erreur avalée, jamais d'exception (${os.nom})`, async () => {
    const w = monde(os, { 'fichier.md': 'x' })
    const absent = normalizePath(native(os, 'Obsidian', 'Absent'))
    expect(await chargeCoffre(w.cx, absent, [])).toBe(undefined)
    expect(await chargeCoffre(w.cx, `${w.racine}/fichier.md`, [])).toBe(undefined)
    expect(w.toasts).toEqual(['revo-flow : coffre introuvable (Absent), flow sans coffre'])
    expect(w.avalees).toEqual(['coffre.lecture', 'coffre.lecture'])
  })

  test(`chemins vides : aucun accès disque, aucun toast (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    expect(await chargeCoffres(w.cx, options([]))).toEqual([])
    expect(w.acces).toBe(0)
    expect(w.homes).toBe(0)
    expect(w.toasts).toEqual([])
    expect(w.avalees).toEqual([])
  })

  test(`index réutilisé si rien n'a changé, relu sinon (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'un', 'b.md': 'deux' })
    const un = await chargeCoffre(w.cx, w.racine, [])
    // Seules les notes comptent : .obsidian/templates.json est relu à chaque fois pour connaître le dossier de modèles.
    const notesLues = () => w.lus.filter(p => p.endsWith('.md')).length
    const lus = notesLues()
    expect(await chargeCoffre(w.cx, w.racine, [])).toBe(un)
    expect(notesLues()).toBe(lus)
    w.ecris('c.md', 'trois')
    const deux = await chargeCoffre(w.cx, w.racine, [])
    expect(deux === un).toBe(false)
    expect(chemins(deux)).toEqual(['a.md', 'b.md', 'c.md'])
    w.ecris('c.md', { text: 'quatre', mtimeMs: 9000 })
    expect((await chargeCoffre(w.cx, w.racine, []))?.notes.find(n => n.nom === 'c')?.corps).toBe('quatre')
  })

  test(`chargeCoffres : coffres résolus, refus et coffre absent partagent le même toast (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    const bon = native(os, 'Obsidian', 'Cerveau')
    const res = await chargeCoffres(w.cx, options([bon, os.home, native(os, 'Obsidian', 'Veille')], []))
    expect(res.map(i => i.coffre)).toEqual(['Cerveau'])
    expect(w.toasts.length).toBe(1)
    expect(w.avalees.length).toBe(2)
  })
}

// ── US 4, 5, 6 : brief, extrait par agent, outil coffre ─────────────────

const COFFRE_TEST = {
  'Router.md': '---\naliases: [GPS PL]\n---\nLe GPS poids lourds avec Mapbox.\n\n[[Supabase]]',
  'Tech/Supabase.md': 'Les policies Supabase avec select.',
  'Tech/Long.md': Array.from({ length: 6 }, (_, i) => `Paragraphe ${i} ${'mot '.repeat(500)}`).join('\n\n'),
  'Perso/Journal.md': '---\nrevo-flow: non\n---\nsecret',
  'Archives/vieux.md': 'vieux pont',
  '_Conventions.md': 'Écrire en français.',
}
const sansCoffre = (cx: CoffreCx) => Object.assign(cx, { opts: { coffre: { chemins: [], ecriture: true, dossier: 'revo-flow/Flows', exclus: [] } } })
const appel = (cx: CoffreCx, args: Record<string, unknown>) => coffreTool(cx, args)

for (const os of OSES) {
  test(`startCoffre : le bloc du brief avec coffre ; sans coffre [] sans disque ni toast ; coffre illisible [] et un toast (${os.nom})`, async () => {
    const w = monde(os, COFFRE_TEST)
    const [brief] = await startCoffre(w.cx, 'les policies supabase')
    expect(brief).toMatch(/^# Coffre « Cerveau » \(4 notes\)/)
    expect(brief).toMatch(/^- Supabase \(Tech\/Supabase\.md\)/m)
    expect(brief).toMatch(/action noter/)
    const vide = monde(os, COFFRE_TEST)
    expect(await startCoffre(sansCoffre(vide.cx), 'supabase')).toEqual([])
    expect(vide.acces + vide.homes).toBe(0)
    const absent = monde(os, {})
    expect(await startCoffre(absent.cx, 'supabase')).toEqual([])
    expect(absent.toasts.length).toBe(1)
  })

  test(`agentCoffre : les notes que la mission cite, après « \\n\\n » ; '' si rien ne correspond ou sans coffre (${os.nom})`, async () => {
    const w = monde(os, COFFRE_TEST)
    const t = await agentCoffre(w.cx, { tasks: [{ title: 'Relire les policies Supabase' }] }, 'Mission de API')
    expect(t).toMatch(/^\n\n# Coffre « Cerveau » : notes liées à ta mission/)
    expect(t).toMatch(/- Supabase \(Tech\/Supabase\.md\)/)
    expect(await agentCoffre(w.cx, { tasks: [] }, 'Kubernetes helm')).toBe('')
    expect(await agentCoffre(sansCoffre(monde(os, COFFRE_TEST).cx), { tasks: [{ title: 'Supabase' }] }, 'Supabase')).toBe('')
    const casse = monde(os, COFFRE_TEST)
    casse.cx.project = () => Promise.reject(new Error('pas de git'))
    expect(await agentCoffre(casse.cx, undefined as never, 42)).toBe('')
  })

  test(`outil chercher : 10 lignes au plus ; requête vide ou coffre absent dits en texte (${os.nom})`, async () => {
    const fichiers: Record<string, string> = {}
    for (let i = 0; i < 14; i++) fichiers[`pont ${i}.md`] = 'pont'
    const w = monde(os, fichiers)
    expect((await appel(w.cx, { action: 'chercher', requete: 'pont' })).split('\n').length).toBe(10)
    expect(await appel(w.cx, { action: 'chercher', requete: ' ' })).toMatch(/chercher demande une requete/)
    expect(await appel(monde(os, {}).cx, { action: 'chercher', requete: 'pont' })).toMatch(/coffre indisponible/)
  })

  test(`outil lire : par nom, alias ou chemin ; partie pour la suite ; exclue par les réglages ; introuvable (${os.nom})`, async () => {
    const w = monde(os, COFFRE_TEST)
    const r = await appel(w.cx, { action: 'lire', note: 'GPS PL' })
    expect(r).toMatch(/^# Router \(Router\.md\) · coffre « Cerveau » · partie 1 sur 1$/m)
    expect(r).toMatch(/^Frontmatter :\naliases: \[GPS PL\]$/m)
    expect(r).toMatch(/^Liens : Supabase$/m)
    expect(await appel(w.cx, { action: 'lire', note: 'Tech/Supabase.md' })).toMatch(/^Rétroliens : Router$/m)
    const un = await appel(w.cx, { action: 'lire', note: 'Long' })
    expect(un).toMatch(/partie 1 sur 2/)
    expect(un).toMatch(/Suite : mcp__revo-flow__coffre action lire, note « Tech\/Long\.md », partie 2\./)
    expect(await appel(w.cx, { action: 'lire', note: 'Long', partie: 2 })).toMatch(/partie 2 sur 2[\s\S]*Paragraphe 5/)
    expect(await appel(w.cx, { action: 'lire', note: 'Journal' })).toBe('revo-flow coffre : « Journal » est exclue par les réglages.')
    expect(await appel(w.cx, { action: 'lire', note: 'Archives/vieux.md' })).toBe('revo-flow coffre : « Archives/vieux.md » est exclue par les réglages.')
    expect(await appel(w.cx, { action: 'lire', note: 'Absente' })).toMatch(/aucune note « Absente »/)
    expect(await appel(w.cx, { action: 'lire' })).toMatch(/lire demande une note/)
    expect(await appel(monde(os, {}).cx, { action: 'lire', note: 'Router' })).toMatch(/coffre indisponible/)
  })

  test(`outil : aucune exception ne remonte ; noter hors flow refusé ; action inconnue (${os.nom})`, async () => {
    const w = monde(os, COFFRE_TEST)
    await appel(w.cx, { action: 'chercher', requete: 'router' })
    // The index is memoized: only the final read of the note fails.
    w.cx.io.fs.read = (() => Promise.reject(new Error('EACCES'))) as never
    expect(await appel(w.cx, { action: 'lire', note: 'Router' })).toBe('revo-flow coffre : EACCES')
    expect(w.avalees).toContain('coffre.outil')
    expect(await appel(w.cx, { action: 'noter', resume: 'x' })).toMatch(/aucun flow en cours/)
    expect(await appel(w.cx, { action: 'constructor' })).toMatch(/action inconnue/)
    expect(await coffreTool(w.cx, undefined as never)).toMatch(/action inconnue/)
  })
}

for (const os of OSES) {
  test(`masque : un secret d'une note du coffre est masqué dans le brief, l'extrait, chercher et lire (${os.nom})`, async () => {
    const w = monde(os, {
      'Supabase.md': '---\ndescription: Supabase sk-ant-api03-abcdefghijklmnop\n---\nLes policies Supabase, mot de passe = hunter2, contact lilian@example.com.',
    })
    const [brief] = await startCoffre(w.cx, 'les policies supabase')
    const extrait = await agentCoffre(w.cx, { tasks: [{ title: 'Relire les policies Supabase' }] }, 'Mission')
    const trouve = await appel(w.cx, { action: 'chercher', requete: 'supabase' })
    const lu = await appel(w.cx, { action: 'lire', note: 'Supabase' })
    for (const t of [brief!, extrait, trouve, lu]) {
      expect(t).toMatch(/Supabase/)
      expect(t).toMatch(/\[masqué\]/)
      expect(t).not.toMatch(/sk-ant-api03|hunter2|lilian@example\.com/)
    }
  })
}

test('horsTrajectoire : les appels des outils cache et coffre ne comptent pas dans la trajectoire des papercuts', () => {
  expect(horsTrajectoire(COFFRE_TOOL)).toBe(true)
  expect(horsTrajectoire(CACHE_TOOL)).toBe(true)
  expect(horsTrajectoire(PAPERCUT_TOOL)).toBe(false)
  expect(horsTrajectoire('Bash')).toBe(false)
})

const tok = (t: string) => Math.ceil(t.length / 4)

for (const os of OSES) {
  test(`suivi : le brief, les extraits et lire servent des notes ; chercher compte ses tokens ; remis à zéro au flow suivant (${os.nom})`, async () => {
    const w = monde(os, COFFRE_TEST)
    const [brief] = await startCoffre(w.cx, 'les policies supabase', 'f1')
    expect(suiviDe(w.cx.coffre, 'f1').servies).toContain('Supabase')
    expect(suiviDe(w.cx.coffre, 'f1').injecte).toBe(tok(brief!))
    const extrait = await agentCoffre(w.cx, { tasks: [{ title: 'Relire les policies Supabase' }] }, 'Mission de API')
    const lu = await appel(w.cx, { action: 'lire', note: 'GPS PL' })
    await appel(w.cx, { action: 'lire', note: 'Journal' })
    await appel(w.cx, { action: 'lire', note: 'Absente' })
    const trouve = await appel(w.cx, { action: 'chercher', requete: 'policies' })
    const s = suiviDe(w.cx.coffre, 'f1')
    expect(s.servies).toContain('Router')
    expect(s.servies).not.toContain('Journal')
    expect(new Set(s.servies).size).toBe(s.servies.length)
    expect(s.injecte).toBe(tok(brief!) + tok(extrait.slice(2)) + tok(lu) + tok(trouve))
    expect(suiviDe(w.cx.coffre, 'autre')).toEqual({ servies: [], injecte: 0 })
    await startCoffre(w.cx, 'kubernetes helm', 'f2')
    expect(suiviDe(w.cx.coffre, 'f1')).toEqual({ servies: [], injecte: 0 })
    const vide = monde(os, COFFRE_TEST)
    await startCoffre(sansCoffre(vide.cx), 'supabase', 'f3')
    expect(suiviDe(vide.cx.coffre, 'f3')).toEqual({ servies: [], injecte: 0 })
    expect(vide.acces + vide.homes).toBe(0)
  })

  test(`coffreDoctor : sans coffre [] sans disque ; pas encore indexé, puis les notes de l'index sans relire ; introuvable, pas un dossier, chemin refusé (${os.nom})`, async () => {
    const vide = monde(os, COFFRE_TEST)
    expect(await coffreDoctor(sansCoffre(vide.cx))).toEqual([])
    expect(vide.acces + vide.homes).toBe(0)
    const w = monde(os, COFFRE_TEST)
    expect(await coffreDoctor(w.cx)).toEqual([{ nom: 'Cerveau' }])
    await chargeCoffres(w.cx, w.cx.opts.coffre)
    w.lus.length = 0
    expect(await coffreDoctor(w.cx)).toEqual([{ nom: 'Cerveau', notes: 4, tronque: false }])
    expect(w.lus).toEqual([])
    expect(w.toasts).toEqual([])
    const absent = monde(os, {})
    const [a] = await coffreDoctor(absent.cx)
    expect(a?.nom).toBe('Cerveau')
    expect(a?.raison).toMatch(/ENOENT/)
    const fichier = monde(os, COFFRE_TEST)
    fichier.cx.opts.coffre.chemins = [`${fichier.racine}/Router.md`]
    expect((await coffreDoctor(fichier.cx))[0]?.raison).toMatch(/^pas un dossier/)
    const perso = monde(os, COFFRE_TEST)
    perso.cx.opts.coffre.chemins = [os.home]
    const [p] = await coffreDoctor(perso.cx)
    expect(typeof p?.raison).toBe('string')
    expect(p?.notes).toBe(undefined)
  })
}
