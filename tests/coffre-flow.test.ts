// Le coffre Obsidian, côté entrées-sorties (hooks/flux/coffre-io.ts) : parcours borné, exclusions, plafonds, coupure, coffre absent.
// Un disque en mémoire derrière un Io factice (sans moteur), sur les deux machines que simulent les tests (Windows et macOS).
import { expect, test } from 'claude-code/testing'

import { COFFRE_NOTES_MAX } from '../hooks/coffre'
import { chargeCoffre, chargeCoffres, creeCoffreEtat, type CoffreCx } from '../hooks/flux/coffre-io'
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
