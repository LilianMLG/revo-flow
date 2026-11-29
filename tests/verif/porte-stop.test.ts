// Le repli de la porte de fin (v3.10) : un plugin géré peut sauter le hook classic.Stop de revo-flow (next.to). À la conclusion
// (turn.complete de l'orchestrateur), la porte est alors jugée comme au Stop : rouge, l'orchestrateur est relancé (prompt.submit) au
// lieu de conclure ; verte, le flow se clôt. Le Stop qui a tourné ne donne jamais de seconde relance. Windows et macOS simulés.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { REPLI_TETE } from '../../hooks/verif/porte'
import { STOP_SAUTE_KEY, noteStopSaute, readStopSaute } from '../../hooks/verif/porte-base'
import type { Flow } from '../../types'
import { OSES, diskKey, native, type Os } from '../helpers/os'

const rootOf = (os: Os) => native(os, 'Documents', 'Front', 'ui-vel')
const NOW = Date.UTC(2026, 10, 29, 9)
const H0 = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const COMMIT = 'c0ffee0000000000000000000000000000000000'
const PKG = JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' }, devDependencies: { typescript: '5.6.0' } })
const RED = { exitCode: 2, stdout: "components/Basket.vue(3,5): error TS2322: Type 'string' is not assignable to type 'number'.\n", stderr: '' }
const GREEN = { exitCode: 0, stdout: '', stderr: '' }
const TOAST = /porte de fin a été sautée par un autre plugin/

const PLAN = {
  titre: 'Code promo panier',
  agents: [
    { nom: 'Front panier', modele: 'sonnet', effort: 'medium', taches: [{ titre: 'Ajouter le champ', type: 'codage' }] },
    { nom: 'API promo', modele: 'opus', effort: 'high', taches: [{ titre: 'Ajouter la mutation', type: 'codage' }] },
  ],
}

/** Le moteur que lit le flow : store, disque et git en mémoire, tsc dont le test choisit la sortie, prompt.submit noté. */
function world(on: On, os: Os) {
  const store: Record<string, unknown> = {}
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
  const clock = mock.clock(on, { now: NOW })
  const sent: string[] = []
  on('prompt.submit', (_$, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  const verifRun = { tsc: GREEN }
  on('process.run', (_$, e) => {
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv.includes('ls-files') || e.argv.includes('status') || e.argv.includes('log') || e.argv.includes('diff')) return out('')
    if (e.argv.includes('--short')) return out('abc1234\n')
    if (e.argv.includes('hash-object')) {
      const paths = ((e as unknown as { init?: { stdin?: string } }).init?.stdin ?? '').split('\n').filter(Boolean)
      return out(`${(paths.length ? paths : [e.argv.at(-1)!]).map(() => H0).join('\n')}\n`)
    }
    if (e.argv.includes('rev-parse') && !e.argv.includes('--abbrev-ref')) return out(`${COMMIT}\n`)
    if (e.argv.includes('tsc')) return { value: { ...verifRun.tsc, isStdoutTruncated: false, isStderrTruncated: false } }
    return out('feat/promo\n')
  })
  on('fs.stat', () => ({ value: { realPath: rootOf(os), kind: 'directory' } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200000 } } }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  const states: Record<string, unknown> = {}
  on('state.set', (_$, e, next) => {
    const w = e as unknown as { key: string; value: unknown }
    states[w.key] = w.value
    return next(e)
  })
  on('session.messages', () => ({ value: [] }) as never)
  on('session.repo', () => ({ value: { root: rootOf(os), remote: null, internal: false, name: 'ui-vel' } }) as never)
  const disk: Record<string, string> = {}
  on('fs.read', (_$, e) => (diskKey(e.path) in disk ? { value: disk[diskKey(e.path)]! } : { deny: `ENOENT ${e.path}` }) as never)
  on('fs.write', (_$, e) => {
    disk[diskKey(e.path)] = e.text
    return { value: undefined } as never
  })
  on('fs.exists', (_$, e) => ({ value: diskKey(e.path) in disk }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__revo-flow__${(e as unknown as { name: string }).name}` } }) as never)
  on('command.register', () => ({ value: { command: 'revo-flow' } }) as never)
  on('agent.register', (_$, e) => ({ value: { agent: `revo-flow:${(e as unknown as { name: string }).name}` } }) as never)
  on('session.surfaces', () => ({ value: ['terminal'] }) as never)
  // AskUserQuestion : la réponse que le test décide (commandes, plan, question de fin).
  const ctl = { answer: 'Utiliser' }
  const asked: string[] = []
  on('tool.call', (_$, e) => {
    if (e.tool === 'AskUserQuestion') {
      asked.push(JSON.stringify(e))
      const questions = (e as unknown as { questions: { question: string }[] }).questions
      return { result: { questions, answers: { [questions[0]!.question]: ctl.answer } } as never }
    }
    return { result: {} as never }
  })
  on('model.complete', () => {
    const usage = { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: { isAnswered: false, reason: 'empty-reply', usage } } as never
  })
  const notified: string[] = []
  const toasts: string[] = []
  on('ui.notify', (_$, e) => {
    notified.push(e.text)
    return { value: { isSent: true } } as never
  })
  on('ui.toast', (_$, e) => {
    toasts.push((e as unknown as { text: string }).text)
    return { value: undefined } as never
  })
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.invalidate', () => ({ value: undefined }) as never)
  on('turn.abort', () => ({ value: undefined }) as never)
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
  const status: Record<string, string> = {}
  on('agent.list', () => ({ value: Object.entries(status).map(([id, st]) => ({ id, description: id, type: 'general-purpose', status: st })) }) as never)
  on('agent.spawn', (_$, e) => {
    const agentId = `a-${e.description.split(' ')[0]!.toLowerCase()}`
    status[agentId] = 'running'
    return { model: e.model ?? 'inherit', agentId } as never
  })
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}) as never)
  on('ui.render', (hook$, e) => h(hook$.ui.resolve(e).Box as never, {}) as never)
  disk[diskKey(`${rootOf(os)}/package.json`)] = PKG
  disk[diskKey(native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'))] = '<template />'
  return { clock, store, sent, verifRun, states, ctl, asked, notified, toasts, status }
}

type World = ReturnType<typeof world>

const spawn = ($: Engine, description: string) =>
  $.agent.spawn({ prompt: `Mission de ${description}`, description, subagentType: 'general-purpose', provider: { kind: 'model' } } as never)

/** /revo-flow, commandes confirmées, plan lancé, un Edit du front, puis les deux agents finis : la prochaine fin de tour conclut. */
async function concluding($: Engine, w: World, os: Os, tsc: typeof GREEN) {
  await $.command.run({ command: 'revo-flow', args: 'ajoute un code promo dans le panier avec validation côté API' } as never)
  await w.clock.advance(1)
  await w.clock.settle()
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  await $.tool.call({ tool: 'Edit', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'), agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = tsc
  for (const id of [front, api]) {
    w.status[id] = 'completed'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: `x-${id}`, reason: 'answer', agentId: id } as never)
    await w.clock.settle()
  }
}

/** Un tour de l'orchestrateur : turn.start, le Stop s'il tourne (stop), puis turn.complete. */
async function leadTurn($: Engine, w: World, turnId: string, opt: { stop?: boolean; reason?: string } = {}) {
  await $.turn.start({ turnId } as never)
  const block = opt.stop ? ((await $.classic.Stop({ stop_hook_active: false } as never)) as { block?: string }).block : undefined
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: opt.reason === 'aborted', turnId, reason: opt.reason ?? 'answer' } as never)
  await w.clock.settle()
  return block
}

const relances = (w: World) => w.sent.filter(t => t.startsWith(REPLI_TETE))
const phase = (w: World) => (w.states.flow as Flow | null | undefined)?.phase

describe('readStopSaute et noteStopSaute', () => {
  test('relu sans confiance ; chaque Stop sauté ajoute un et date le dernier', () => {
    expect(readStopSaute(undefined)).toEqual({ fois: 0 })
    expect(readStopSaute({ fois: 'x', derniere: 3 })).toEqual({ fois: 0 })
    expect(readStopSaute({ fois: -2, derniere: '2026-11-29T09:00:00.000Z' })).toEqual({ fois: 0 })
    expect(readStopSaute({ fois: 2.7, derniere: '2026-11-29T09:00:00.000Z' })).toEqual({ fois: 2, derniere: '2026-11-29T09:00:00.000Z' })
    expect(noteStopSaute(undefined, 'a')).toEqual({ fois: 1, derniere: 'a' })
    expect(noteStopSaute({ fois: 4, derniere: 'a' }, 'b')).toEqual({ fois: 5, derniere: 'b' })
  })
})

for (const os of OSES) {
  describe(`repli de la porte de fin (${os.nom})`, () => {
    test('Stop sauté, porte rouge : l’orchestrateur est relancé avec le rapport, le flow ne se clôt pas ; compté, un seul toast', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os)
      await concluding($, w, os, RED)
      await leadTurn($, w, 'lead-1')
      expect(relances(w)).toHaveLength(1)
      expect(relances(w)[0]).toMatch(/sautée par un autre plugin[\s\S]*Vérification revo-flow : rouge \(tentative 1\/3\)[\s\S]*TS2322/)
      expect(phase(w)).not.toBe('done')
      expect(w.notified.join('\n')).not.toMatch(/terminé/)
      expect(readStopSaute(w.store[STOP_SAUTE_KEY]).fois).toBe(1)
      expect(readStopSaute(w.store[STOP_SAUTE_KEY]).derniere).toMatch(/^2026-11-29T09:00/)
      // Toujours rouge à la conclusion suivante : une relance de plus (tentative 2), toujours un seul toast.
      await leadTurn($, w, 'lead-2')
      expect(relances(w)).toHaveLength(2)
      expect(relances(w)[1]).toMatch(/rouge \(tentative 2\/3\)/)
      expect(w.toasts.filter(t => TOAST.test(t))).toHaveLength(1)
      expect(readStopSaute(w.store[STOP_SAUTE_KEY]).fois).toBe(2)
    })

    test('Stop sauté, porte verte : le flow se clôt « vérifié ✓ », sans relance', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os)
      await concluding($, w, os, GREEN)
      await leadTurn($, w, 'lead-1')
      expect(relances(w)).toEqual([])
      expect(phase(w)).toBe('done')
      expect(w.notified.join('\n')).toMatch(/« Code promo panier » terminé · vérifié ✓/)
      expect(readStopSaute(w.store[STOP_SAUTE_KEY]).fois).toBe(1)
    })

    test('Stop qui a tourné : son block suffit, aucune relance du repli ni compte', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os)
      await concluding($, w, os, RED)
      expect(await leadTurn($, w, 'lead-1', { stop: true })).toMatch(/rouge \(tentative 1\/3\)/)
      expect(relances(w)).toEqual([])
      // Le Stop a tourné : la conclusion suit son verdict, sans juger la porte une seconde fois.
      expect(phase(w)).toBe('done')
      expect(w.store[STOP_SAUTE_KEY]).toBeUndefined()
      expect(w.toasts.filter(t => TOAST.test(t))).toEqual([])
    })

    test('plafond : après 3 relances, la question de fin ; « Terminer non vérifié » clôt le flow sans relance', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os)
      await concluding($, w, os, RED)
      for (const n of [1, 2, 3]) await leadTurn($, w, `lead-${n}`)
      expect(relances(w)).toHaveLength(3)
      w.ctl.answer = 'Terminer non vérifié'
      await leadTurn($, w, 'lead-4')
      expect(relances(w)).toHaveLength(3)
      expect(w.asked.at(-1)!).toMatch(/La vérification reste rouge après \d tentatives/)
      expect(phase(w)).toBe('done')
      expect(w.notified.join('\n')).toMatch(/terminé · non vérifié \(typecheck ✗\) · accepté/)
    })

    test('porte en observateur : aucune relance, le flow se clôt', { options: { verif: 'observer' } }, async ($, on) => {
      const w = world(on, os)
      await concluding($, w, os, RED)
      await leadTurn($, w, 'lead-1')
      expect(relances(w)).toEqual([])
      expect(phase(w)).toBe('done')
    })

    test('tour interrompu (Échap) : pas un Stop sauté, aucune relance', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os)
      await concluding($, w, os, RED)
      await leadTurn($, w, 'lead-1', { reason: 'aborted' })
      expect(relances(w)).toEqual([])
      expect(w.store[STOP_SAUTE_KEY]).toBeUndefined()
    })
  })
}
