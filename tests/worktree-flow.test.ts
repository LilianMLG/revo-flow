// Le worktree voisin d'un flow (v3.15), au niveau du mod : quand les écritures du flow hors de la racine tombent toutes dans un autre
// worktree du même dépôt (../ui-vel-1021), la porte y lance ses commandes et y calcule ses fichiers, le rapport et le bloc bilan le
// nomment avec ses fichiers, et les garde-fous ne signalent plus ces écritures « hors dépôt ». Deux worktrees : comportement d'avant.
// Le monde est celui de tests/verif/porte-stop.test.ts, avec git worktree list. Windows et macOS simulés.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Flow, GardeDeclenchement } from '../types'
import { OSES, diskKey, native, type Os } from './helpers/os'

const rootOf = (os: Os) => native(os, 'Documents', 'Front', 'ui-vel')
const wtOf = (os: Os, n = '1021') => native(os, 'Documents', 'Front', `ui-vel-${n}`)
const NOW = Date.UTC(2026, 11, 5, 9)
const H0 = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const COMMIT = 'c0ffee0000000000000000000000000000000000'
const PKG = JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' }, devDependencies: { typescript: '5.6.0' } })
const SCRATCH = '/private/tmp/claude-501/session/scratchpad'

const PLAN = {
  titre: 'Code promo panier',
  agents: [
    { nom: 'Front panier', modele: 'sonnet', effort: 'medium', taches: [{ titre: 'Ajouter le champ', type: 'codage' }] },
    { nom: 'API promo', modele: 'opus', effort: 'high', taches: [{ titre: 'Ajouter la mutation', type: 'codage' }] },
  ],
}

/** git worktree list --porcelain : la racine, puis les worktrees voisins donnés. */
const porcelain = (os: Os, voisins: string[]) =>
  [rootOf(os), ...voisins].map((w, i) => `worktree ${w.replace(/\\/g, '/')}\nHEAD ${H0}\nbranch refs/heads/b${i}\n`).join('\n')

const memeDossier = (a: string | undefined, b: string) => (a ?? '').replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()

function world(on: On, os: Os, voisins: string[]) {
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
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  // Chaque commande et son dossier ; dans le worktree, git status et ls-files voient le fichier écrit par l'agent.
  const runs: { argv: readonly string[]; cwd: string | undefined }[] = []
  on('process.run', (_$, e) => {
    const cwd = (e as unknown as { init?: { cwd?: string } }).init?.cwd
    runs.push({ argv: e.argv, cwd })
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    const dansWt = voisins.length === 1 && memeDossier(cwd, voisins[0]!)
    if (e.argv.includes('worktree')) return out(porcelain(os, voisins))
    if (e.argv.includes('status')) return out(dansWt ? ' M components/Basket.vue\0' : '')
    if (e.argv.includes('ls-files')) return out(dansWt ? 'components/Basket.vue\0' : '')
    if (e.argv.includes('log') || e.argv.includes('diff')) return out('')
    if (e.argv.includes('--show-prefix')) return out('\n')
    if (e.argv.includes('--short')) return out('abc1234\n')
    if (e.argv.includes('hash-object')) {
      const paths = ((e as unknown as { init?: { stdin?: string } }).init?.stdin ?? '').split('\n').filter(Boolean)
      return out(`${(paths.length ? paths : [e.argv.at(-1)!]).map(() => H0).join('\n')}\n`)
    }
    if (e.argv.includes('rev-parse') && !e.argv.includes('--abbrev-ref')) return out(`${COMMIT}\n`)
    if (e.argv.includes('tsc')) return out('')
    return out('feat/promo\n')
  })
  on('fs.stat', () => ({ value: { realPath: rootOf(os), kind: 'directory' } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200000 } } }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '', scratchpadDir: SCRATCH } }) as never)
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
  const ctl = { answer: 'Utiliser' }
  on('tool.call', (_$, e) => {
    if (e.tool === 'AskUserQuestion') {
      const questions = (e as unknown as { questions: { question: string }[] }).questions
      return { result: { questions, answers: { [questions[0]!.question]: ctl.answer } } as never }
    }
    return { result: {} as never }
  })
  on('model.complete', () => {
    const usage = { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: { isAnswered: false, reason: 'empty-reply', usage } } as never
  })
  const toasts: string[] = []
  on('ui.notify', () => ({ value: { isSent: true } }) as never)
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
  const prompts: Record<string, string> = {}
  on('agent.list', () => ({ value: Object.entries(status).map(([id, st]) => ({ id, description: id, type: 'general-purpose', status: st })) }) as never)
  on('agent.spawn', (_$, e) => {
    const agentId = `a-${e.description.split(' ')[0]!.toLowerCase()}`
    status[agentId] = 'running'
    prompts[agentId] = e.prompt
    return { model: e.model ?? 'inherit', agentId } as never
  })
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}) as never)
  on('ui.render', (hook$, e) => h(hook$.ui.resolve(e).Box as never, {}) as never)
  disk[diskKey(`${rootOf(os)}/package.json`)] = PKG
  disk[diskKey(native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'))] = '<template />'
  for (const w of voisins) {
    disk[diskKey(`${w}/package.json`)] = PKG
    disk[diskKey(native(os, ...w.split(/[\\/]/).slice(-3), 'components', 'Basket.vue'))] = '<template />'
  }
  return { clock, store, ctl, toasts, status, runs, disk, states, prompts }
}

type World = ReturnType<typeof world>

const spawn = ($: Engine, description: string) =>
  $.agent.spawn({ prompt: `Mission de ${description}`, description, subagentType: 'general-purpose', provider: { kind: 'model' } } as never)

/** /revo-flow, commandes confirmées, plan lancé ; « Front panier » écrit Basket.vue dans le dossier donné, le flow reste en cours. */
async function ecritDans($: Engine, w: World, os: Os, dossier: string) {
  await $.command.run({ command: 'revo-flow', args: 'ajoute un code promo dans le panier avec validation côté API' } as never)
  await w.clock.advance(1)
  await w.clock.settle()
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  await spawn($, 'API promo')
  const file_path = native(os, ...dossier.split(/[\\/]/).slice(-3), 'components', 'Basket.vue')
  await $.tool.call({ tool: 'Edit', file_path, agentId: front, tool_use_id: 'u0' } as never)
}

/** Un vérificateur lancé hors plan : son id et la tâche ajoutée à son prompt. */
async function verificateur($: Engine, w: World) {
  const v = (await $.agent.spawn({ prompt: 'Vérifie le flow', description: 'Vérificateur', subagentType: 'revo-flow:verifier', provider: { kind: 'model' } } as never)).agentId!
  return { v, tache: w.prompts[v] ?? '' }
}

const bashDe = ($: Engine, command: string, agentId: string) => $.tool.call({ tool: 'Bash', command, agentId } as never)

/** /revo-flow, commandes confirmées, plan lancé ; chaque agent écrit Basket.vue dans le dossier donné, puis tous finissent et le flow conclut. */
async function flowDans($: Engine, w: World, os: Os, dossiers: string[]) {
  await $.command.run({ command: 'revo-flow', args: 'ajoute un code promo dans le panier avec validation côté API' } as never)
  await w.clock.advance(1)
  await w.clock.settle()
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const ids = [(await spawn($, 'Front panier')).agentId!, (await spawn($, 'API promo')).agentId!]
  const ecrits = []
  for (const [i, d] of dossiers.entries()) {
    const file_path = native(os, ...d.split(/[\\/]/).slice(-3), 'components', 'Basket.vue')
    ecrits.push(await $.tool.call({ tool: 'Edit', file_path, agentId: ids[i % 2], tool_use_id: `u${i}` } as never))
  }
  for (const id of ids) {
    w.status[id] = 'completed'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: `x-${id}`, reason: 'answer', agentId: id } as never)
    await w.clock.settle()
  }
  await $.turn.start({ turnId: 'lead' } as never)
  await $.classic.Stop({ stop_hook_active: false } as never)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'lead', reason: 'answer' } as never)
  await w.clock.settle()
  return ecrits
}

const horsDepot = (w: World) => ((w.states.flow as Flow | undefined)?.garde ?? ([] as GardeDeclenchement[])).filter(d => d.famille === 'hors-depot')
const rapportOf = (w: World) => Object.entries(w.disk).find(([k]) => k.includes('/rapports/'))?.[1] ?? ''
const tscDans = (w: World) => w.runs.filter(r => r.argv.includes('tsc')).map(r => (r.cwd ?? '').replace(/\\/g, '/').toLowerCase())
const bas = (p: string) => p.replace(/\\/g, '/').toLowerCase()

for (const os of OSES) {
  describe(`worktree voisin du même dépôt, v3.15 (${os.nom})`, () => {
    test('porte, rapport, bilan et garde-fous travaillent dans ../ui-vel-1021', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os, [wtOf(os)])
      const [ecrit] = await flowDans($, w, os, [wtOf(os)])
      expect(ecrit!.deny).toBeUndefined()
      // Garde-fous : l'écriture dans le worktree n'est pas « hors dépôt ».
      expect(horsDepot(w)).toEqual([])
      expect(w.toasts.filter(t => t.startsWith('revo-flow garde-fous'))).toEqual([])
      // Porte : la base de référence tourne à la racine au lancement (rien n'est encore écrit), la porte de fin dans le worktree.
      expect(tscDans(w)).toEqual([bas(rootOf(os)), bas(wtOf(os))])
      // Rapport : la ligne Worktree, le fichier relatif au worktree, et le bloc bilan.
      const md = rapportOf(w)
      expect(md).toContain('**Worktree** : ../ui-vel-1021')
      expect(md).toContain('components/Basket.vue')
      expect(md).toMatch(/"worktree":\s*"\.\.\/ui-vel-1021"/)
      expect(md).toMatch(/"fichiers":\s*\[\s*"components\/Basket\.vue"\s*\]/)
    })

    test('deux worktrees : comportement d’avant (porte à la racine, rapport sans worktree, la seconde écriture signalée hors dépôt)', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os, [wtOf(os), wtOf(os, '1022')])
      await flowDans($, w, os, [wtOf(os), wtOf(os, '1022')])
      // La première écriture tombe dans un seul worktree au moment où la garde la voit ; la seconde en ouvre un deuxième.
      expect(horsDepot(w)).toHaveLength(1)
      expect(horsDepot(w)[0]!.agent).toBe('API promo')
      expect(tscDans(w).every(c => c === bas(rootOf(os)))).toBe(true)
      const md = rapportOf(w)
      expect(md).not.toContain('Worktree')
      expect(md).not.toMatch(/"worktree"/)
    })

    test('vérificateur (v3.16.1) : sa tâche donne le worktree et la commande cd … && ; elle passe son filtre, un cd ailleurs non ; la revue d’architecture lit le worktree', async ($, on) => {
      const w = world(on, os, [wtOf(os)])
      await ecritDans($, w, os, wtOf(os))
      const { v, tache } = await verificateur($, w)
      expect(tache).toMatch(/Le flow a écrit dans le worktree .*ui-vel-1021, pas dans la racine de ta session\./)
      expect(tache).toContain('depuis le worktree du flow (cd ci-dessus)')
      const [, dossier, commande] = /^cd "(.+)" && (.+)$/m.exec(tache) ?? []
      expect(bas(dossier ?? '')).toBe(bas(wtOf(os)))
      // La commande donnée par la tâche passe le filtre du vérificateur, telle quelle.
      const ok = await bashDe($, `cd "${dossier}" && ${commande}`, v)
      expect(ok.deny).toBeUndefined()
      expect((await bashDe($, `cd "${dossier}" && cat components/Basket.vue`, v)).deny).toBeUndefined()
      // Un cd vers un autre dossier, ou une écriture derrière le cd : refusés, et le refus redonne la forme permise.
      const ailleurs = await bashDe($, `cd "${wtOf(os, '1022')}" && ${commande}`, v)
      expect(ailleurs.deny).toMatch(/^revo-flow : commande refusée, le vérificateur est en lecture seule\./)
      expect(ailleurs.deny).toMatch(/Le flow est dans le worktree .*ui-vel-1021 : lance-y les commandes avec cd ".*ui-vel-1021" && <commande>/)
      expect((await bashDe($, `cd "${dossier}" && rm -rf components`, v)).deny).toMatch(/lecture seule/)
      // La revue d'architecture : merge-base et diff de la branche lus dans le worktree, plus à la racine.
      const archi = w.runs.filter(r => r.argv.includes('merge-base') || r.argv.includes('--name-status'))
      expect(archi.length).toBeGreaterThan(0)
      expect(archi.every(r => bas(r.cwd ?? '') === bas(wtOf(os)))).toBe(true)
    })

    test('vérificateur sans worktree : tâche d’avant (depuis la racine), cd vers un worktree voisin refusé', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os, [wtOf(os)])
      await ecritDans($, w, os, rootOf(os))
      const { v, tache } = await verificateur($, w)
      expect(tache).toContain('depuis la racine du projet')
      expect(tache).not.toContain('worktree')
      const r = await bashDe($, `cd "${wtOf(os)}" && git diff`, v)
      expect(r.deny).toMatch(/lecture seule/)
      expect(r.deny).not.toContain('worktree')
      expect((await bashDe($, 'git diff', v)).deny).toBeUndefined()
    })

    test('aucune écriture hors de la racine : git worktree list n’est jamais lancé', { options: { architecture: false } }, async ($, on) => {
      const w = world(on, os, [wtOf(os)])
      await flowDans($, w, os, [rootOf(os)])
      expect(w.runs.some(r => r.argv.includes('worktree'))).toBe(false)
      expect(rapportOf(w)).not.toContain('Worktree')
    })
  })
}
