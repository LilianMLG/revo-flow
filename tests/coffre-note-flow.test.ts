// La note de flow écrite dans le coffre (hooks/flux/coffre-note-io.ts) et l'action noter de l'outil coffre (hooks/flux/coffre-io.ts).
// Un disque en mémoire derrière un Io factice (sans moteur), sur les deux machines que simulent les tests (Windows et macOS).
import { expect, test } from 'claude-code/testing'

import { HUB_FLOWS } from '../hooks/coffre-note'
import { dayKey } from '../hooks/lib'
import { coffreTool, creeCoffreEtat } from '../hooks/flux/coffre-io'
import { ecrireNoteFlow, finCoffre, prendDeclaration, type CoffreNoteCx } from '../hooks/flux/coffre-note-io'
import { cheminRapport } from '../hooks/flux/journal-io'
import { creePapercutsEtat } from '../hooks/flux/papercuts-io'
import type { Papercut } from '../hooks/papercut'
import type { Gate } from '../hooks/verif/porte-base'
import { normalizePath, type Io } from '../hooks/cache/store'
import type { Entry, Flow, FlowAgent, Lead } from '../types'
import type { VerifJournal } from '../types/verif'
import { OSES, diskKey, native, type Os } from './helpers/os'

const FLOW_ID = '1760259600000'
const DEBUT = Date.UTC(2026, 9, 12, 12)
const FIN = DEBUT + 12 * 60_000
const DATE = dayKey(new Date(FIN))
const NOTE = `${DATE} Code promo panier.md`
const DOSSIER = 'revo-flow/Flows'

const flowDe = (o: Partial<Flow> = {}): Flow =>
  ({ id: FLOW_ID, request: 'r', title: 'Code promo panier', summary: '', project: 'ui-vel', branch: 'feat/promo', phase: 'running', startedAt: DEBUT, endedAt: FIN, agents: [{ costUsd: 0.5 } as FlowAgent], ...o }) as Flow
const LEAD = { costUsd: 0.3 } as Lead
const VERT = { etat: 'verifie' } as VerifJournal
const ROUGE = { etat: 'non-verifie' } as VerifJournal
const GATE = { flowId: FLOW_ID, criteres: [{ id: 'C1', texte: 'a' }, { id: 'C2', texte: 'b' }], verdicts: [{ id: 'C1', verdict: 'ok', preuve: '' }] } as unknown as Gate

/** Un coffre en mémoire (chemins relatifs au coffre) et tout ce que la note de flow demande. */
function monde(os: Os, fichiers: Record<string, string> = {}) {
  const racine = normalizePath(native(os, 'Obsidian', 'Cerveau'))
  const disque = new Map<string, string>()
  const m = {
    racine,
    acces: 0,
    homes: 0,
    ecrits: [] as string[],
    toasts: [] as string[],
    avalees: [] as string[],
    flow: flowDe() as Flow | null,
    gate: GATE as Gate | undefined,
    entrees: [] as Entry[],
    racineProjet: undefined as string | undefined,
    echecEcriture: false,
    ecris(rel: string, t: string) {
      disque.set(diskKey(`${racine}/${rel}`), t)
    },
    lis: (rel: string) => disque.get(diskKey(`${racine}/${rel}`)),
  }
  for (const [rel, t] of Object.entries(fichiers)) m.ecris(rel, t)
  const dossier = (d: string) => [...disque.keys()].some(k => k.startsWith(d + '/'))
  const absent = (p: string) => Promise.reject(new Error(`ENOENT ${p}`))
  const io = {
    fs: {
      read: (p: string) => {
        m.acces++
        const t = disque.get(diskKey(p))
        return t === undefined ? absent(p) : Promise.resolve(t)
      },
      exists: (p: string) => {
        m.acces++
        return Promise.resolve(disque.has(diskKey(p)))
      },
      write: (p: string, t: string) => {
        m.acces++
        if (m.echecEcriture) return Promise.reject(new Error('EACCES'))
        m.ecrits.push(diskKey(p).slice(diskKey(racine).length + 1))
        disque.set(diskKey(p), t)
        return Promise.resolve()
      },
      stat: (p: string) => {
        m.acces++
        const k = diskKey(p)
        const t = disque.get(k)
        if (t !== undefined) return Promise.resolve({ kind: 'file', size: t.length, mtimeMs: 5000, isLink: false })
        return dossier(k) ? Promise.resolve({ kind: 'dir', size: 0, mtimeMs: 0, isLink: false }) : absent(p)
      },
      list: (p: string) => {
        m.acces++
        const d = diskKey(p)
        if (!dossier(d)) return absent(p)
        const vus = new Map<string, 'file' | 'dir'>()
        for (const k of disque.keys()) if (k.startsWith(d + '/')) vus.set(k.slice(d.length + 1).split('/')[0]!, k.slice(d.length + 1).includes('/') ? 'dir' : 'file')
        return Promise.resolve([...vus].map(([name, kind]) => ({ name, kind, size: disque.get(`${d}/${name}`)?.length ?? 0, mtimeMs: disque.size, isLink: false })))
      },
    },
    now: () => Promise.resolve(1_000_000),
    home: () => {
      m.homes++
      return Promise.resolve(os.home)
    },
  } as unknown as Io
  const cx = {
    coffre: creeCoffreEtat(),
    io,
    opts: { coffre: { chemins: [racine], ecriture: true, dossier: DOSSIER, exclus: [] as string[] } },
    project: () => Promise.resolve('ui-vel'),
    flow: () => Promise.resolve(m.flow),
    toast: (t: string) => void m.toasts.push(t),
    avale: (ou: string) => () => {
      m.avalees.push(ou)
      return undefined
    },
    papercuts: creePapercutsEtat(),
    cache: { learned: { flowId: '', features: [] as string[] } },
    entrees: () => Promise.resolve(m.entrees),
    gate: () => m.gate,
    racineProjet: () => Promise.resolve(m.racineProjet),
  } as unknown as CoffreNoteCx
  return { ...m, cx, m }
}

const noter = (cx: CoffreNoteCx, args: Record<string, unknown>) => coffreTool(cx, { action: 'noter', ...args })
const DECLARE = { resume: 'Un champ code promo.', fait: ['Champ ajouté'], decisions: ['Validation côté API : un seul endroit'], pieges: ['Le panier vide : pas de champ'] }
/** Laisse passer les microtâches : ce qui n'attend pas la porte a eu le temps de s'écrire. */
const laisse = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

for (const os of OSES) {
  test(`noter : refusé à un sous-agent, en lecture seule, hors flow, vide ; rien n'est écrit au moment de noter (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    expect(await noter(w.cx, { ...DECLARE, agentId: 'agent-1' })).toMatch(/réservé à l’orchestrateur/)
    expect(w.cx.coffre.declaration).toBe(undefined)
    const seule = monde(os)
    seule.cx.opts.coffre.ecriture = false
    expect(await noter(seule.cx, DECLARE)).toMatch(/lecture seule/)
    expect(seule.cx.coffre.declaration).toBe(undefined)
    w.m.flow = null
    expect(await noter(w.cx, DECLARE)).toMatch(/aucun flow en cours/)
    w.m.flow = flowDe({ phase: 'done' })
    expect(await noter(w.cx, DECLARE)).toMatch(/aucun flow en cours/)
    w.m.flow = flowDe()
    expect(await noter(w.cx, { liens: ['a'] })).toMatch(/attend au moins resume/)
    expect(await noter(w.cx, DECLARE)).toMatch(/^revo-flow coffre : noté ; la note « Code promo panier » sera écrite dans le coffre après la porte/)
    expect(await noter(w.cx, { fait: 'Un\n- Deux' })).toMatch(/déclaration remplacée/)
    expect(w.cx.coffre.declaration).toEqual({ flowId: FLOW_ID, declare: { fait: ['Un', 'Deux'] } })
    expect(w.ecrits).toEqual([])
    expect(prendDeclaration(w.cx.coffre, 'autre')).toBe(undefined)
    expect(prendDeclaration(w.cx.coffre, FLOW_ID)).toEqual({ fait: ['Un', 'Deux'] })
    expect(w.cx.coffre.declaration).toBe(undefined)
  })

  test(`note écrite après la porte, au bon chemin, avec le verdict et la déclaration ; hub créé ; secret masqué (${os.nom})`, async () => {
    const w = monde(os, { 'Tech/Supabase.md': 'Les policies.' })
    await noter(w.cx, { ...DECLARE, fait: ['Clé sk-ant-api03-abcdefghijklmnop posée'], decisions: ['mot de passe = hunter2'], liens: ['Supabase', 'Inconnue'] })
    let porte!: (v: VerifJournal) => void
    const p = ecrireNoteFlow(w.cx, flowDe(), LEAD, new Promise<VerifJournal | undefined>(r => (porte = r)))
    await laisse()
    expect(w.ecrits).toEqual([])
    porte(VERT)
    const chemin = await p
    expect(chemin).toBe(`${w.racine}/${DOSSIER}/${NOTE}`)
    expect(w.ecrits).toEqual([`${DOSSIER}/${NOTE}`, `${DOSSIER}/${HUB_FLOWS}.md`])
    const note = w.lis(`${DOSSIER}/${NOTE}`)!
    expect(note).toMatch(/^---\ntype: flow\ntags: \[revo-flow, flow, projet\/ui-vel\]/)
    expect(note).toMatch(/^verdict: vérifié$/m)
    expect(note).toMatch(/^branche: feat\/promo$/m)
    expect(note).toMatch(/^- Porte de vérification : vérifié ✓$/m)
    expect(note).toMatch(/^- Critères : C1 ok ✓, C2 sans verdict$/m)
    expect(note).toMatch(/^- Durée : 12 m 00$/m)
    expect(note).toMatch(/^- Coût : \d+,\d\d €$/m)
    expect(note).toMatch(/## Déclaré par l'orchestrateur[\s\S]*Un champ code promo\.[\s\S]*### Décisions/)
    expect(note).not.toMatch(/sk-ant-api03|hunter2/)
    expect(note).toMatch(/Clé \[masqué\] posée/)
    expect(note).toMatch(/Notes du coffre utilisées : \[\[Supabase\]\], Inconnue$/m)
    expect(note).toMatch(/Tous les flows : \[\[Flows revo-flow\]\]/)
    expect(w.lis(`${DOSSIER}/${HUB_FLOWS}.md`)).toMatch(new RegExp(`^- \\[\\[${DATE} Code promo panier\\]\\] · vérifié$`, 'm'))
    expect(w.cx.coffre.declaration).toBe(undefined)
    expect(w.toasts).toEqual([])
  })

  test(`nom déjà pris dans le coffre ou sur le disque : suffixe (2), (3), aucune note écrasée (${os.nom})`, async () => {
    const w = monde(os, { [`Ailleurs/${NOTE}`]: 'ancienne', 'Prive/x.md': 'x' })
    expect(await ecrireNoteFlow(w.cx, flowDe(), LEAD, Promise.resolve(VERT))).toBe(`${w.racine}/${DOSSIER}/${DATE} Code promo panier (2).md`)
    expect(w.lis(`Ailleurs/${NOTE}`)).toBe('ancienne')
    // Excluded folder: the index misses the note, the disk check still sees it.
    const x = monde(os, { [`${DOSSIER}/${NOTE}`]: 'ancienne', 'a.md': 'a' })
    x.cx.opts.coffre.exclus = ['revo-flow']
    expect(await ecrireNoteFlow(x.cx, flowDe(), LEAD, Promise.resolve(VERT))).toBe(`${x.racine}/${DOSSIER}/${DATE} Code promo panier (2).md`)
    expect(x.lis(`${DOSSIER}/${NOTE}`)).toBe('ancienne')
    expect(await ecrireNoteFlow(x.cx, flowDe(), LEAD, Promise.resolve(VERT))).toBe(`${x.racine}/${DOSSIER}/${DATE} Code promo panier (3).md`)
  })

  test(`fichiers modifiés relatifs à la racine du dépôt, pas au chemin court ; ceux d'ailleurs écartés (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    const depot = normalizePath(native(os, 'Documents', 'Dev APP', 'revo-flow'))
    w.m.racineProjet = depot
    w.m.entrees = [
      { path: native(os, 'Documents', 'Dev APP', 'revo-flow', 'README.md'), rel: 'Dev APP/revo-flow/README.md' },
      { path: native(os, 'Documents', 'Dev APP', 'revo-flow', 'hooks', 'coffre.ts'), rel: 'revo-flow/hooks/coffre.ts' },
      { path: native(os, '.claude', 'plans', 'plan.md'), rel: '.claude/plans/plan.md' },
    ] as Entry[]
    await ecrireNoteFlow(w.cx, flowDe(), LEAD, Promise.resolve(VERT))
    const note = w.lis(`${DOSSIER}/${NOTE}`)!
    expect(note).toMatch(/### Fichiers modifiés\n\n- README\.md\n- hooks\/coffre\.ts\n/)
    expect(note).not.toMatch(/Dev APP|plan\.md/)
  })

  test(`hub « Flows revo-flow » créé au premier flow, puis complété en tête (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    await ecrireNoteFlow(w.cx, flowDe(), LEAD, Promise.resolve(VERT))
    w.m.gate = undefined
    await ecrireNoteFlow(w.cx, flowDe({ id: '2', title: 'Second flow' }), LEAD, Promise.resolve(ROUGE))
    const hub = w.lis(`${DOSSIER}/${HUB_FLOWS}.md`)!
    expect(hub).toMatch(/^type: hub$/m)
    const lignes = hub.split('\n').filter(l => l.startsWith('- [['))
    expect(lignes).toEqual([`- [[${DATE} Second flow]] · non vérifié`, `- [[${DATE} Code promo panier]] · vérifié`])
  })

  test(`filet sans noter : flow/auto, du calculé seul (verdict, fichiers du dépôt, papercuts, fiches) ; la déclaration d'un autre flow est ignorée (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    w.cx.coffre.declaration = { flowId: 'autre', declare: { resume: 'pas pour ce flow' } }
    w.m.entrees = [{ rel: 'components/Basket.vue' }, { rel: 'C:/Users/x/.claude/plan.md' }, { rel: '../voisin/x.ts' }, { rel: 'api\\promo.ts' }] as Entry[]
    w.cx.papercuts.flowPapercuts = { flowId: FLOW_ID, list: [{ quoi: 'Lancer le lint', obtenu: 'Option inconnue' } as Papercut] }
    w.cx.cache.learned = { flowId: FLOW_ID, features: ['panier'] }
    w.m.gate = { ...GATE, flowId: 'autre' } as Gate
    await ecrireNoteFlow(w.cx, flowDe(), LEAD, Promise.resolve(ROUGE))
    const note = w.lis(`${DOSSIER}/${NOTE}`)!
    expect(note).toMatch(/^tags: \[revo-flow, flow, flow\/auto, projet\/ui-vel\]$/m)
    expect(note).toMatch(/^verdict: non vérifié$/m)
    expect(note).not.toMatch(/Déclaré par l'orchestrateur|pas pour ce flow|Critères/)
    expect(note).toMatch(/### Fichiers modifiés\n\n- components\/Basket\.vue\n- api\/promo\.ts\n/)
    expect(note).not.toMatch(/plan\.md|voisin/)
    expect(note).toMatch(/- Lancer le lint → Option inconnue/)
    expect(note).toMatch(/fiche cache « panier »/)
    expect(w.cx.coffre.declaration).toEqual({ flowId: 'autre', declare: { resume: 'pas pour ce flow' } })
  })

  test(`flow arrêté, lecture seule : aucun fichier ; la déclaration du flow est oubliée (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    await noter(w.cx, DECLARE)
    expect(await ecrireNoteFlow(w.cx, flowDe({ isStopped: true }), LEAD, Promise.resolve(VERT))).toBe(undefined)
    expect(await ecrireNoteFlow(w.cx, flowDe({ isStopped: true, arret: 'budget' }), LEAD, Promise.resolve(VERT))).toBe(undefined)
    expect(w.cx.coffre.declaration).toBe(undefined)
    w.cx.opts.coffre.ecriture = false
    expect(await ecrireNoteFlow(w.cx, flowDe(), LEAD, Promise.resolve(VERT))).toBe(undefined)
    expect(w.ecrits).toEqual([])
    expect(w.m.acces).toBe(0)
  })

  test(`sans coffre : aucun fichier, aucun accès disque, aucun toast (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    w.cx.opts.coffre.chemins = []
    let lu = false
    w.cx.entrees = () => ((lu = true), Promise.resolve([]))
    expect(await ecrireNoteFlow(w.cx, flowDe(), LEAD, Promise.resolve(VERT))).toBe(undefined)
    expect(w.m.acces + w.m.homes).toBe(0)
    expect(lu).toBe(false)
    expect(w.toasts).toEqual([])
    expect(w.avalees).toEqual([])
  })

  test(`écriture impossible ou coffre absent : erreur avalée (coffre.ecriture), un toast au plus, jamais d'exception (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    w.m.echecEcriture = true
    expect(await ecrireNoteFlow(w.cx, flowDe(), LEAD, Promise.resolve(VERT))).toBe(undefined)
    expect(await ecrireNoteFlow(w.cx, flowDe({ id: '2' }), LEAD, Promise.reject(new Error('porte')))).toBe(undefined)
    expect(w.avalees).toEqual(['coffre.ecriture', 'coffre.ecriture'])
    expect(w.toasts).toEqual(['revo-flow : note de flow non écrite dans le coffre (EACCES)'])
    const vide = monde(os)
    expect(await ecrireNoteFlow(vide.cx, flowDe(), LEAD, Promise.resolve(VERT))).toBe(undefined)
    expect(vide.ecrits).toEqual([])
    expect(vide.toasts.length).toBe(1)
    expect(vide.avalees).toEqual(['coffre.lecture'])
  })
}

for (const os of OSES) {
  test(`finCoffre : bilan lu avant la porte (notes servies, tokens), note écrite ; elle cite les notes servies en liens et le rapport du flow (${os.nom})`, async () => {
    const w = monde(os, { 'Tech/Supabase.md': 'Les policies.' })
    w.cx.coffre.suivi = { flowId: FLOW_ID, servies: ['Supabase', 'Disparue'], injecte: 120 }
    await noter(w.cx, DECLARE)
    let porte!: (v: VerifJournal) => void
    const p = finCoffre(w.cx, flowDe(), LEAD, new Promise<VerifJournal | undefined>(r => (porte = r)))
    // A next flow resets the follow-up while this one waits for its gate.
    w.cx.coffre.suivi = { flowId: 'suivant', servies: ['Autre'], injecte: 9 }
    porte(VERT)
    expect(await p).toEqual({ servies: ['Supabase', 'Disparue'], injecte: 120, ecrite: `${w.racine}/${DOSSIER}/${NOTE}` })
    const note = w.lis(`${DOSSIER}/${NOTE}`)!
    const rapport = cheminRapport(os.home, flowDe())!
    expect(rapport.endsWith('/.claude/revo-flow/rapports/code-promo-panier.md')).toBe(true)
    expect(note).toMatch(/^- Notes du coffre servies : \[\[Supabase\]\], Disparue$/m)
    expect(note).toContain(`- Rapport du flow : \`${rapport}\``)
    expect(note.indexOf('- Notes du coffre servies')).toBeLessThan(note.indexOf("## Déclaré par l'orchestrateur"))
    expect(note).toContain('notes-lues: [Supabase, Disparue]')
  })

  test(`finCoffre : la raison quand la note n'est pas écrite (lecture seule, flow arrêté, coffre illisible, écriture ratée), le filet ; sans coffre undefined (${os.nom})`, async () => {
    const w = monde(os, { 'a.md': 'a' })
    expect(await finCoffre(w.cx, flowDe(), LEAD, Promise.resolve(VERT))).toEqual({ servies: [], injecte: 0, ecrite: `${w.racine}/${DOSSIER}/${NOTE}`, raison: 'filet' })
    expect(await finCoffre(w.cx, flowDe({ isStopped: true, arret: 'budget' }), LEAD, Promise.resolve(VERT))).toEqual({ servies: [], injecte: 0, raison: 'arrete' })
    w.cx.opts.coffre.ecriture = false
    expect(await finCoffre(w.cx, flowDe(), LEAD, Promise.resolve(VERT))).toEqual({ servies: [], injecte: 0, raison: 'lecture-seule' })
    const illisible = monde(os)
    expect(await finCoffre(illisible.cx, flowDe(), LEAD, Promise.resolve(VERT))).toEqual({ servies: [], injecte: 0, raison: 'illisible' })
    const rate = monde(os, { 'a.md': 'a' })
    rate.m.echecEcriture = true
    expect(await finCoffre(rate.cx, flowDe(), LEAD, Promise.resolve(VERT))).toEqual({ servies: [], injecte: 0, raison: 'erreur', erreur: 'EACCES' })
    const sans = monde(os, { 'a.md': 'a' })
    sans.cx.opts.coffre.chemins = []
    expect(await finCoffre(sans.cx, flowDe(), LEAD, Promise.resolve(VERT))).toBe(undefined)
    expect(sans.m.acces + sans.m.homes).toBe(0)
  })
}
