// Garde-fous du flow (v3.10, P4) : tests d'intégration au niveau du mod (register.tsx). Pendant un flow, une lecture de secrets, une commande
// destructive ou une écriture hors du dépôt est signalée (avertir : toast, l'appel passe) ou refusée (refuser, avec le motif) ; hors flow
// et avec l'option off, rien. Le monde de test est celui de tests/papercut-flow.test.ts. Windows et macOS simulés.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Flow, GardeDeclenchement } from '../types'
import { OSES, WINDOWS, diskKey, native, type Os } from './helpers/os'

const rootOf = (os: Os) => native(os, 'Documents', 'Front', 'ui-vel')
const NOW = Date.UTC(2026, 10, 29, 9)
const SCRATCH = '/private/tmp/claude-501/session/scratchpad'

const PLAN = {
  titre: 'Code promo panier',
  resume: 'Un champ code promo dans le panier, validé côté GraphQL.',
  agents: [
    { nom: 'Front panier', role: 'Champ et affichage', modele: 'sonnet', effort: 'medium', taches: ['Lire le panier', 'Ajouter le champ'] },
    { nom: 'API promo', modele: 'opus', effort: 'high', taches: ['Lire le schéma', 'Ajouter la mutation'] },
  ],
}

function world(on: On, os: Os = WINDOWS, store: Record<string, unknown> = {}, infoOk = true) {
  // Le store du plugin en mémoire, lisible par le test ; une copie à chaque lecture et écriture.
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
  const sent: { text: string; context: readonly string[] }[] = []
  on('prompt.submit', (_$, e) => {
    sent.push({ text: e.text, context: e.context ?? [] })
    return { text: e.text }
  })
  on('process.run', (_$, e) => {
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv.includes('ls-files')) return out('')
    if (e.argv.includes('status') || e.argv.includes('log') || e.argv.includes('diff')) return out('')
    if (e.argv.includes('--short')) return out('abc1234\n')
    if (e.argv.includes('hash-object')) return out('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0\n')
    if (e.argv.includes('rev-parse') && !e.argv.includes('--abbrev-ref')) return out('c0ffee0000000000000000000000000000000000\n')
    return out('feat/promo\n')
  })
  on('fs.stat', () => ({ value: { realPath: rootOf(os), kind: 'directory' } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200000 } } }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  // infoOk à false : $.session.info échoue, la garde doit alors laisser passer (hooks enregistrés avant toute action sur $).
  on('session.info', () => (infoOk ? { value: { transcriptPath: '', scratchpadDir: SCRATCH } } : { deny: 'indisponible' }) as never)
  // Ce que le mod écrit dans son état partagé, dernière valeur par clé.
  const states: Record<string, unknown> = {}
  on('state.set', (_$, e, next) => {
    const w = e as unknown as { key: string; value: unknown }
    states[w.key] = w.value
    return next(e)
  })
  on('session.messages', () => ({ value: [] }) as never)
  on('session.repo', () => ({ value: { root: rootOf(os), remote: null, internal: false, name: 'ui-vel' } }) as never)
  // Un disque en mémoire (graphes du cache, plans, rapports).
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
  // Le dialogue ui.ask (outil AskUserQuestion) : la réponse est celle que le test décide.
  const asked: string[] = []
  const toasts: string[] = []
  const ctl = { answer: 'Lancer' }
  on('session.surfaces', () => ({ value: ['terminal'] }) as never)
  on('tool.call', (_$, e) => {
    if (e.tool === 'AskUserQuestion') {
      asked.push(JSON.stringify(e))
      const questions = (e as unknown as { questions: { question: string }[] }).questions
      return { result: { questions, answers: { [questions[0]!.question]: ctl.answer } } as never }
    }
    // Un outil qui échoue : le test passe `echec` (le texte de l'erreur) ; l'outil rend un résultat en erreur.
    const echec = (e as unknown as { echec?: unknown }).echec
    if (typeof echec === 'string') return { result: echec as never, isError: true, text: echec } as never
    return { result: {} as never }
  })
  on('model.complete', () => {
    const usage = { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: { isAnswered: false, reason: 'empty-reply', usage } } as never
  })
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
  on('agent.list', () => ({ value: Object.entries(status).map(([id, st]) => ({ id, description: id, type: 'general-purpose', status: st })) }) as never)
  const prompts: string[] = []
  on('agent.spawn', (_$, e) => {
    prompts.push(e.prompt)
    const agentId = `a-${e.description.split(' ')[0]!.toLowerCase()}`
    status[agentId] = 'running'
    return { model: e.model ?? 'inherit', agentId } as never
  })
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}) as never)
  on('ui.render', (hook$, e) => h(hook$.ui.resolve(e).Box as never, {}) as never)
  return { clock, store, sent, prompts, status, ctl, asked, toasts, registered, disk, states }
}

type World = ReturnType<typeof world>

async function launch($: Engine, w: World, demande = 'ajoute un code promo dans le panier avec validation côté API') {
  const r = await $.command.run({ command: 'revo-flow', args: demande } as never)
  await w.clock.advance(1)
  await w.clock.settle()
  return r
}

const spawn = ($: Engine, description: string) =>
  $.agent.spawn({ prompt: `Mission de ${description}`, description, subagentType: 'general-purpose', provider: { kind: 'model' } } as never)

async function twoRunning($: Engine, w: World) {
  const r = await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  return { front, api, context: (r.context ?? []).join('\n') }
}

const endTurn = async ($: Engine, w: World, agentId: string) => {
  w.status[agentId] = 'completed'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'x', reason: 'answer', agentId } as never)
  await w.clock.settle()
}

/** Les deux agents finissent, puis le tour de l'orchestrateur : le flow se clôt (rapport et journal). */
async function finish($: Engine, w: World, front: string, api: string) {
  await endTurn($, w, front)
  await endTurn($, w, api)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
}


const garde = (w: World) => ((w.states.flow as Flow | undefined)?.garde ?? []) as GardeDeclenchement[]
const gardeToasts = (w: World) => w.toasts.filter(t => t.startsWith('revo-flow garde-fous'))
const journalOf = (w: World) => (w.store.journal as Record<string, unknown>[])[0]!
const rapportOf = (w: World) => Object.entries(w.disk).find(([k]) => k.includes('/rapports/'))?.[1] ?? ''
const dehors = (os: Os) => native(os, 'Documents', 'Autre', 'notes.txt')

for (const os of OSES) {
  test(`avertir (défaut) [${os.nom}] : l'appel passe, un toast, compté au journal et au rapport`, async ($, on) => {
    const w = world(on, os)
    const { front, api } = await twoRunning($, w)
    const lu = await $.tool.call({ tool: 'Read', file_path: '.env', agentId: front } as never)
    expect(lu.deny).toBeUndefined()
    expect(gardeToasts(w)).toEqual(['revo-flow garde-fous : lecture du fichier de secrets « .env »'])
    // Une commande destructive de l'orchestrateur et une écriture hors dépôt d'un agent : signalées, elles passent aussi.
    const push = await $.tool.call({ tool: 'Bash', command: 'git reset --hard HEAD~1' } as never)
    const ecrit = await $.tool.call({ tool: 'Write', file_path: dehors(os), agentId: api } as never)
    expect(push.deny).toBeUndefined()
    expect(ecrit.deny).toBeUndefined()
    expect(gardeToasts(w)).toHaveLength(3)
    expect(garde(w).map(d => [d.famille, d.agent, d.refuse])).toEqual([
      ['secrets', 'Front panier', false],
      ['destructif', 'orchestrateur', false],
      ['hors-depot', 'API promo', false],
    ])
    await finish($, w, front, api)
    expect(journalOf(w)).toMatchObject({ garde: { avertis: 3, refus: { secrets: 0, destructif: 0, horsDepot: 0 } } })
    const md = rapportOf(w)
    expect(md).toContain('## Garde-fous')
    expect(md).toContain('- secrets, signalé (passé) : lecture du fichier de secrets « .env » (agent Front panier)')
    expect(md).toContain('(agent orchestrateur)')
  })

  test(`refuser [${os.nom}] : l'appel est refusé avec le motif, sans toast, compté par famille`, { options: { garde: 'refuser' } as never }, async ($, on) => {
    const w = world(on, os)
    const { front, api } = await twoRunning($, w)
    const lu = await $.tool.call({ tool: 'Read', file_path: '.env.local', agentId: front } as never)
    expect(lu.deny).toContain('lecture du fichier de secrets « .env.local »')
    const push = await $.tool.call({ tool: 'Bash', command: 'git reset --hard HEAD~1', agentId: api } as never)
    expect(push.deny).toContain('git reset --hard')
    const ecrit = await $.tool.call({ tool: 'Edit', file_path: dehors(os), agentId: front } as never)
    expect(ecrit.deny).toContain('écriture hors du dépôt')
    expect(gardeToasts(w)).toEqual([])
    expect(garde(w).every(d => d.refuse)).toBe(true)
    await finish($, w, front, api)
    expect(journalOf(w)).toMatchObject({ garde: { avertis: 0, refus: { secrets: 1, destructif: 1, horsDepot: 1 } } })
    expect(rapportOf(w)).toContain('- destructif, refusé :')
  })

  test(`un appel sans risque passe en silence [${os.nom}] : dans le dépôt, dans le scratchpad, un .env.example`, { options: { garde: 'refuser' } as never }, async ($, on) => {
    const w = world(on, os)
    const { front, api } = await twoRunning($, w)
    for (const call of [
      { tool: 'Read', file_path: '.env.example' },
      { tool: 'Read', file_path: 'src/panier.ts' },
      { tool: 'Edit', file_path: 'src/panier.ts' },
      { tool: 'Write', file_path: `${SCRATCH}/essai.md` },
      { tool: 'Bash', command: 'git status' },
    ]) {
      expect((await $.tool.call({ ...call, agentId: front } as never)).deny).toBeUndefined()
    }
    expect(garde(w)).toEqual([])
    await finish($, w, front, api)
    expect(journalOf(w)).toMatchObject({ garde: { avertis: 0, refus: { secrets: 0, destructif: 0, horsDepot: 0 } } })
    expect(rapportOf(w)).not.toContain('Garde-fous')
  })

  test(`hors flow [${os.nom}] : rien, même en refuser`, { options: { garde: 'refuser' } as never }, async ($, on) => {
    const w = world(on, os)
    const lu = await $.tool.call({ tool: 'Read', file_path: '.env' } as never)
    const push = await $.tool.call({ tool: 'Bash', command: 'git reset --hard' } as never)
    expect(lu.deny).toBeUndefined()
    expect(push.deny).toBeUndefined()
    expect(w.toasts).toEqual([])
  })

  test(`off [${os.nom}] : rien pendant le flow, rien au journal ni au rapport`, { options: { garde: 'off' } as never }, async ($, on) => {
    const w = world(on, os)
    const { front, api } = await twoRunning($, w)
    const lu = await $.tool.call({ tool: 'Read', file_path: '.env', agentId: front } as never)
    const ecrit = await $.tool.call({ tool: 'Write', file_path: dehors(os), agentId: api } as never)
    expect(lu.deny).toBeUndefined()
    expect(ecrit.deny).toBeUndefined()
    expect(gardeToasts(w)).toEqual([])
    expect(garde(w)).toEqual([])
    await finish($, w, front, api)
    expect('garde' in journalOf(w)).toBe(false)
    expect(rapportOf(w)).not.toContain('Garde-fous')
  })
}

test('un plantage du contrôle laisse passer l\'appel (la garde est ouverte)', async ($, on) => {
  const w = world(on, WINDOWS, {}, false)
  const { front } = await twoRunning($, w)
  // Le scratchpad de la session illisible : la garde ne doit jamais refuser sur un plantage.
  const lu = await $.tool.call({ tool: 'Read', file_path: 'src/panier.ts', agentId: front } as never)
  expect(lu.deny).toBeUndefined()
})
