import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { GOUTS_MAX, GOUT_RAPPEL, addGout, goutBrief, goutKey, goutListText, parseGout, readGouts, type Gout } from '../hooks/gout'
import { GOUT_GLOBAL_KEY, goutCommand, goutTool, startGout, type GoutCx } from '../hooks/flux/gout-io'
import { leadBrief } from '../hooks/lib'
import { WINDOWS, diskKey, native, type Os } from './helpers/os'

const ctx = { flow: 'Un flow', le: '2026-12-05T10:00:00.000Z' }

/** Un goût valide : ce que parseGout rendrait, avec les champs qu'on veut changer. */
const gt = (over: Partial<Gout> = {}): Gout => {
  const r = parseGout({ refus: 'Un bouton en dégradé', pourquoi: 'Le dégradé fait style IA.', ...(over as Record<string, unknown>) }, { flow: over.flow ?? ctx.flow, le: over.le ?? ctx.le })
  if ('error' in r) throw new Error(r.error)
  return { ...r.gout, ...(over.vu === undefined ? {} : { vu: over.vu }) }
}

// ── Module pur ───────────────────────────────────────────────────────────

describe('parseGout', () => {
  test('refus et pourquoi suffisent : portée projet, vu 1, id « gt- » et 8 caractères, contexte repris', () => {
    const r = parseGout({ refus: 'La maquette du profil', pourquoi: 'Trop chargée.' }, ctx)
    if ('error' in r) throw new Error(r.error)
    expect(r.gout).toEqual({ id: r.gout.id, refus: 'La maquette du profil', pourquoi: 'Trop chargée.', portee: 'projet', flow: 'Un flow', le: ctx.le, vu: 1 })
    expect(/^gt-[0-9a-f]{8}$/.test(r.gout.id)).toBe(true)
  })

  test('refus ou pourquoi manquant, vide ou non textuel : une erreur en français pour le modèle', () => {
    for (const input of [{}, { refus: 'a' }, { pourquoi: 'b' }, { refus: '  ', pourquoi: 'b' }, { refus: 'a', pourquoi: 42 }, null, 'texte']) {
      const r = parseGout(input, ctx)
      expect('error' in r && r.error.startsWith('revo-flow gout : ')).toBe(true)
    }
  })

  test('règle : « toujours … » ou « jamais … », sinon une erreur ; portée globale gardée, inconnue ramenée à projet', () => {
    const ok = parseGout({ refus: 'a', pourquoi: 'b', regle: 'Jamais de carte dans une carte', portee: 'global' }, ctx)
    expect('gout' in ok && [ok.gout.regle, ok.gout.portee]).toEqual(['Jamais de carte dans une carte', 'global'])
    const ko = parseGout({ refus: 'a', pourquoi: 'b', regle: 'pas de carte dans une carte' }, ctx)
    expect('error' in ko && ko.error.includes('« toujours » ou « jamais »')).toBe(true)
    const p = parseGout({ refus: 'a', pourquoi: 'b', portee: 'équipe' }, ctx)
    expect('gout' in p && p.gout.portee).toBe('projet')
  })

  test('secrets masqués, espaces repliés, textes tronqués à 300 caractères', () => {
    const r = parseGout({ refus: `Le jeton ghp_${'a'.repeat(30)} dans la PR`, pourquoi: `${'x'.repeat(400)}`, regle: 'toujours\n  masquer' }, ctx)
    if ('error' in r) throw new Error(r.error)
    expect(r.gout.refus).toBe('Le jeton [masqué] dans la PR')
    expect(r.gout.pourquoi).toHaveLength(300)
    expect(r.gout.pourquoi.endsWith('…')).toBe(true)
    expect(r.gout.regle).toBe('toujours masquer')
  })

  test('même pourquoi à la ponctuation et à la casse près : même clé, même id, quels que soient le refus et la règle ; une autre portée, une autre clé', () => {
    expect(gt({ pourquoi: 'Le dégradé fait style IA !' }).id).toBe(gt().id)
    expect(gt({ refus: 'Autre chose', regle: 'jamais de dégradé' }).id).toBe(gt().id)
    expect(goutKey(gt({ portee: 'global' }))).not.toBe(goutKey(gt()))
    expect(gt({ pourquoi: 'Trop long.' }).id).not.toBe(gt().id)
  })
})

describe('addGout et readGouts', () => {
  test('même clé : fusion (vu + 1, dernier refus, date et flow) et en tête ; sinon ajout en tête', () => {
    const a = gt()
    const b = gt({ pourquoi: 'Trop de texte.' })
    let r = addGout([], a)
    expect([r.nouveau, r.vu]).toEqual([true, 1])
    r = addGout(r.list, b)
    expect(r.list.map(x => x.pourquoi)).toEqual(['Trop de texte.', 'Le dégradé fait style IA.'])
    r = addGout(r.list, gt({ refus: 'Le badge en dégradé', le: '2026-12-06T08:00:00.000Z', flow: 'Flow 2', regle: 'jamais de dégradé' }))
    expect([r.nouveau, r.vu]).toEqual([false, 2])
    expect(r.list[0]).toMatchObject({ id: a.id, refus: 'Le badge en dégradé', vu: 2, le: '2026-12-06T08:00:00.000Z', flow: 'Flow 2', regle: 'jamais de dégradé' })
    expect(r.list).toHaveLength(2)
  })

  test('au plus 50 : les plus anciens tombent', () => {
    let list: Gout[] = []
    for (let i = 0; i < GOUTS_MAX + 3; i++) list = addGout(list, gt({ pourquoi: `raison ${'n'.repeat(i + 1)}` })).list
    expect(list).toHaveLength(GOUTS_MAX)
    expect(list.at(-1)!.pourquoi).toBe(`raison ${'n'.repeat(4)}`)
  })

  test('readGouts : seuls les objets valides ; vu ramené à 1 au moins ; autre chose qu’un tableau donne []', () => {
    const ok = gt({ vu: 3 })
    expect(readGouts([ok, { ...ok, vu: -2 }, { ...ok, refus: '' }, { ...ok, id: 3 }, { ...ok, le: undefined }, null, 'x'])).toEqual([ok, { ...ok, vu: 1 }])
    expect(readGouts({})).toEqual([])
    expect(readGouts(undefined)).toEqual([])
  })
})

describe('goutBrief et goutListText', () => {
  test('vide sans goût ; le global puis le projet, chacun des plus vus et plus récents aux autres ; règle, refus, ×n, tous projets ; rappel', () => {
    expect(goutBrief([], [])).toBe('')
    const glob = gt({ portee: 'global', pourquoi: 'Sobre avant tout.', regle: 'jamais de style IA', vu: 1 })
    const p1 = gt({ pourquoi: 'Trop chargé.', vu: 1, le: '2026-12-01T00:00:00.000Z' })
    const p2 = gt({ pourquoi: 'Mauvais ton.', vu: 1, le: '2026-12-04T00:00:00.000Z' })
    const p3 = gt({ pourquoi: 'Pas tutoyé.', vu: 4 })
    const brief = goutBrief([glob], [p1, p2, p3])
    expect(brief.split('\n')).toEqual([
      '## Goût de l’utilisateur (refus passés)',
      '- jamais de style IA : Sobre avant tout. (refusé : Un bouton en dégradé ; tous projets)',
      '- Pas tutoyé. (refusé : Un bouton en dégradé ; ×4)',
      '- Mauvais ton. (refusé : Un bouton en dégradé)',
      '- Trop chargé. (refusé : Un bouton en dégradé)',
      GOUT_RAPPEL,
    ])
  })

  test('15 au plus', () => {
    const projet = Array.from({ length: 20 }, (_, i) => gt({ pourquoi: `raison ${i}` }))
    expect(goutBrief([], projet).split('\n').filter(l => l.startsWith('- '))).toHaveLength(15)
    expect(goutBrief([], projet, 3).split('\n').filter(l => l.startsWith('- '))).toHaveLength(3)
  })

  test('goutListText : aucun refus ; sinon le compte, le global puis le projet', () => {
    expect(goutListText([], [], 'ui-vel')).toBe('revo-flow gout · ui-vel : aucun refus noté.')
    const t = goutListText([gt({ portee: 'global' })], [gt({ pourquoi: 'Trop long.', regle: 'toujours court' })], 'ui-vel')
    expect(t).toMatch(/^revo-flow gout · ui-vel : 2 goûts\n\nTous projets \(1 goût\) :\n- gt-[0-9a-f]{8} · global/)
    expect(t).toContain('Projet ui-vel (1 goût) :')
    expect(t).toContain('  règle : toujours court')
    expect(t).toContain('  pourquoi : Trop long.')
    expect(t).toContain('  vu ×1 · 2026-12-05 · Un flow')
  })

  test('la consigne de l’orchestrateur rappelle l’outil gout et la transmission du goût', () => {
    for (const b of [leadBrief(true), leadBrief(false, false)]) {
      expect(b).toContain('mcp__revo-flow__gout action noter')
      expect(b).toContain('aux agents qui produisent du visible (texte, UI, doc)')
    }
  })
})

// ── Côté moteur, sur un contexte factice ─────────────────────────────────

function cxDe(opts: { repo?: boolean; answer?: string; flow?: string } = {}) {
  const store: Record<string, unknown> = {}
  const asked: { question: string; options: string[] }[] = []
  const cx: GoutCx = {
    cache: {} as never,
    io: { repo: async () => (opts.repo === false ? null : { root: '/Users/x/Documents/Front/ui-vel' }), root: async () => undefined } as never,
    store: {
      get: async k => store[k],
      set: async (k, v) => {
        store[k] = JSON.parse(JSON.stringify(v))
      },
      delete: async k => {
        delete store[k]
      },
    },
    now: async () => Date.UTC(2026, 11, 5, 10),
    flow: async () => (opts.flow ? ({ title: opts.flow } as never) : null),
    askOr: async (question, options) => {
      asked.push({ question, options })
      return opts.answer ?? 'Annuler'
    },
    avale: ((_ou: string, repli?: unknown) => () => repli) as never,
  }
  const projetKey = () => Object.keys(store).find(k => k.startsWith('gout:') && k !== GOUT_GLOBAL_KEY)
  return { cx, store, asked, projetKey }
}

describe('goutTool, startGout et goutCommand', () => {
  test('noter : rangé sous gout:<projet>, puis fusionné ; global sous gout:global ; erreurs dites en texte', async () => {
    const { cx, store, projetKey } = cxDe({ flow: 'Refonte profil' })
    expect(await goutTool(cx, { action: 'noter', refus: 'a' })).toMatch(/^revo-flow gout : « refus »/)
    expect(await goutTool(cx, { action: 'lire', refus: 'a', pourquoi: 'b' })).toBe('revo-flow gout : action inconnue ; seule « noter » existe.')
    expect(await goutTool(cx, { agentId: 'a1', action: 'noter', refus: 'a', pourquoi: 'b' })).toContain('réservé à l’orchestrateur')
    expect(store).toEqual({})
    expect(await goutTool(cx, { action: 'noter', refus: 'Carte dans une carte', pourquoi: 'Trop chargé.' })).toMatch(/^revo-flow gout : noté \(gt-[0-9a-f]{8}, projet, vu ×1\)/)
    expect(await goutTool(cx, { action: 'noter', refus: 'Encore une carte', pourquoi: 'Trop chargé !' })).toMatch(/vu ×2/)
    expect(projetKey()).toMatch(/^gout:./)
    expect(store[projetKey()!]).toMatchObject([{ refus: 'Encore une carte', vu: 2, flow: 'Refonte profil' }])
    expect(await goutTool(cx, { action: 'noter', refus: 'x', pourquoi: 'Partout.', portee: 'global' })).toMatch(/global, vu ×1/)
    expect(store[GOUT_GLOBAL_KEY]).toHaveLength(1)
  })

  test('sans projet : un goût de projet est refusé, un goût global passe ; le store en panne ne fait pas lever', async () => {
    const { cx, store } = cxDe({ repo: false })
    expect(await goutTool(cx, { action: 'noter', refus: 'a', pourquoi: 'b' })).toContain('pas de projet git ici')
    expect(await goutTool(cx, { action: 'noter', refus: 'a', pourquoi: 'b', portee: 'global' })).toMatch(/noté/)
    expect(Object.keys(store)).toEqual([GOUT_GLOBAL_KEY])
    const casse = cxDe().cx
    casse.store.set = async () => {
      throw new Error('disque plein')
    }
    expect(await goutTool(casse, { action: 'noter', refus: 'a', pourquoi: 'b' })).toBe('revo-flow gout : non noté pour l’instant ; continue.')
  })

  test('startGout : [] sans goût ; le bloc avec le global et le projet', async () => {
    const { cx } = cxDe()
    expect(await startGout(cx)).toEqual([])
    await goutTool(cx, { action: 'noter', refus: 'a', pourquoi: 'Du projet.' })
    await goutTool(cx, { action: 'noter', refus: 'b', pourquoi: 'De partout.', portee: 'global' })
    const [bloc] = await startGout(cx)
    expect(bloc!.indexOf('De partout.')).toBeLessThan(bloc!.indexOf('Du projet.'))
  })

  test('goutCommand : la liste ; clear demande confirmation, Annuler ne change rien, le projet seul ou tout', async () => {
    const w = cxDe()
    expect(await goutCommand(w.cx, false)).toBe('revo-flow gout · ui-vel : aucun refus noté.')
    expect(await goutCommand(w.cx, true)).toBe('revo-flow gout · ui-vel : aucun refus noté.')
    await goutTool(w.cx, { action: 'noter', refus: 'a', pourquoi: 'Du projet.' })
    expect(await goutCommand(w.cx, true)).toBe('revo-flow gout · ui-vel : rien n’a été effacé.')
    expect(w.asked[0]).toEqual({ question: 'Effacer le goût noté sur ui-vel (1 goût du projet, 0 goût en global) ?', options: ['Effacer ceux du projet', 'Annuler'] })
    expect(Object.keys(w.store)).toHaveLength(1)

    const tout = cxDe({ answer: 'Tout effacer (global compris)' })
    await goutTool(tout.cx, { action: 'noter', refus: 'a', pourquoi: 'Du projet.' })
    await goutTool(tout.cx, { action: 'noter', refus: 'b', pourquoi: 'De partout.', portee: 'global' })
    expect(await goutCommand(tout.cx, false)).toMatch(/^revo-flow gout · ui-vel : 2 goûts/)
    expect(await goutCommand(tout.cx, true)).toBe('revo-flow gout · ui-vel : goût du projet et goût global effacés.')
    expect(tout.asked[0]!.options).toEqual(['Effacer ceux du projet', 'Tout effacer (global compris)', 'Annuler'])
    expect(tout.store).toEqual({})

    const projet = cxDe({ answer: 'Effacer ceux du projet' })
    await goutTool(projet.cx, { action: 'noter', refus: 'a', pourquoi: 'Du projet.' })
    await goutTool(projet.cx, { action: 'noter', refus: 'b', pourquoi: 'De partout.', portee: 'global' })
    expect(await goutCommand(projet.cx, true)).toBe('revo-flow gout · ui-vel : goût du projet effacé.')
    expect(Object.keys(projet.store)).toEqual([GOUT_GLOBAL_KEY])
    expect(await goutCommand(cxDe({ repo: false }).cx, false)).toBe('revo-flow gout : pas de projet git ici.')
  })
})

// ── Dans le mod (register.tsx) ───────────────────────────────────────────

const rootOf = (os: Os) => native(os, 'Documents', 'Front', 'ui-vel')
const GOUT = 'mcp__revo-flow__gout'

function world(on: On, store: Record<string, unknown> = {}, os: Os = WINDOWS) {
  const copy = (v: unknown) => (v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as unknown))
  on('store.get', (_$, e) => ({ value: copy(store[e.key]) }) as never)
  on('store.set', (_$, e) => {
    store[e.key] = copy(e.value)
    return { value: undefined } as never
  })
  on('store.delete', (_$, e) => {
    delete store[e.key]
    return { value: undefined } as never
  })
  on('store.keys', () => ({ value: Object.keys(store) }) as never)
  mock.env(on, os.env)
  const clock = mock.clock(on, { now: Date.UTC(2026, 11, 5, 9) })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('process.run', (_$, e) => {
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv.includes('ls-files') || e.argv.includes('status') || e.argv.includes('log') || e.argv.includes('diff')) return out('')
    if (e.argv.includes('hash-object')) return out('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0\n')
    if (e.argv.includes('rev-parse') && !e.argv.includes('--abbrev-ref')) return out('c0ffee0000000000000000000000000000000000\n')
    return out('feat/gout\n')
  })
  on('fs.stat', () => ({ value: { realPath: rootOf(os), kind: 'directory' } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200000 } } }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.messages', () => ({ value: [] }) as never)
  on('session.repo', () => ({ value: { root: rootOf(os), remote: null, internal: false, name: 'ui-vel' } }) as never)
  const disk: Record<string, string> = {}
  on('fs.read', (_$, e) => (diskKey(e.path) in disk ? { value: disk[diskKey(e.path)]! } : { deny: `ENOENT ${e.path}` }) as never)
  on('fs.write', (_$, e) => {
    disk[diskKey(e.path)] = e.text
    return { value: undefined } as never
  })
  on('fs.exists', (_$, e) => ({ value: diskKey(e.path) in disk }) as never)
  const registered: string[] = []
  on('tool.register', (_$, e) => {
    registered.push((e as unknown as { name: string }).name)
    return { value: { tool: `mcp__revo-flow__${(e as unknown as { name: string }).name}` } } as never
  })
  on('command.register', () => ({ value: { command: 'revo-flow' } }) as never)
  on('agent.register', (_$, e) => ({ value: { agent: `revo-flow:${(e as unknown as { name: string }).name}` } }) as never)
  on('session.surfaces', () => ({ value: ['terminal'] }) as never)
  on('tool.call', () => ({ result: {} as never }))
  on('ui.notify', () => ({ value: { isSent: true } }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.invalidate', () => ({ value: undefined }) as never)
  let shown = false
  on('ui.panes', () => ({ value: shown ? [{ id: 'revo-flow', title: 'revo-flow', isPlaced: true }] : [] }) as never)
  on('ui.open', () => {
    shown = true
    return { value: { isPlaced: true } } as never
  })
  on('ui.close', () => {
    shown = false
    return { value: undefined } as never
  })
  on('agent.list', () => ({ value: [] }) as never)
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}) as never)
  on('ui.render', (hook$, e) => h(hook$.ui.resolve(e).Box as never, {}) as never)
  return { clock, store, registered }
}

const run = async ($: Engine, args: string) => (await $.command.run({ command: 'revo-flow', args } as never)).text ?? ''

test('mod : outil gout déclaré, refus noté par l’orchestrateur, goût rappelé au flow suivant ; /revo-flow gout et bilan répondent', async ($, on) => {
  const global = gt({ portee: 'global', pourquoi: 'Sobre, jamais style IA.' })
  const w = world(on, { [GOUT_GLOBAL_KEY]: [global] })
  expect(await run($, 'gout')).toMatch(/^revo-flow gout · ui-vel : 1 goût/)
  expect(await run($, 'goût')).toMatch(/^revo-flow gout · ui-vel : 1 goût/)
  expect(await run($, 'bilan')).toBe('revo-flow bilan · ui-vel : aucun rapport de flow pour ce projet.')
  expect(await run($, 'bilan 5')).toBe('revo-flow bilan · ui-vel : aucun rapport de flow pour ce projet.')

  const r = await $.command.run({ command: 'revo-flow', args: 'refais la page profil' } as never)
  await w.clock.advance(1)
  await w.clock.settle()
  expect(w.registered).toContain('gout')
  const contexte = (r.context ?? []).join('\n')
  expect(contexte).toContain('## Goût de l’utilisateur (refus passés)')
  expect(contexte).toContain('Sobre, jamais style IA.')
  expect(contexte).toContain('mcp__revo-flow__gout action noter')

  const note = await $.tool.call({ tool: GOUT, action: 'noter', refus: 'La carte dans une carte', pourquoi: 'Trop chargé.', regle: 'jamais de carte dans une carte' } as never)
  expect(JSON.stringify(note)).toMatch(/revo-flow gout : noté \(gt-[0-9a-f]{8}, projet, vu ×1\)/)
  const sousAgent = await $.tool.call({ tool: GOUT, agentId: 'a-front', action: 'noter', refus: 'a', pourquoi: 'b' } as never)
  expect(JSON.stringify(sousAgent)).toContain('réservé à l’orchestrateur')
  const cles = Object.keys(w.store).filter(k => k.startsWith('gout:'))
  expect(cles).toHaveLength(2)
  expect(await run($, 'gout')).toMatch(/^revo-flow gout · ui-vel : 2 goûts/)
  expect(await run($, 'version')).toMatch(/^revo-flow/)
})
