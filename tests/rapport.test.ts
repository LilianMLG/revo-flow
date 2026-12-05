import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { bilanDuRapport, enClair, fichiersRapport, rapportMarkdown, type RapportInput } from '../hooks/rapport'
import { lireRapport } from '../hooks/bilan'
import type { StatusEntry } from '../hooks/cache/store'
import type { EtatGit } from '../hooks/livraison'
import { cheminRapport, coffreField } from '../hooks/flux/journal-io'
import { gardeJournal } from '../hooks/flux/garde-io'
import { fmt } from '../hooks/lib'
import type { Entry, Flow, FlowAgent, GardeDeclenchement, Lead, VerifJournal, WebView } from '../types'
import { OSES, WINDOWS, diskKey, native, type Os } from './helpers/os'

const rootOf = (os: Os) => native(os, 'Documents', 'Front', 'ui-vel')
const NOW = Date.UTC(2026, 9, 12, 9)

const PLAN = {
  titre: 'Code promo panier',
  resume: 'Un champ code promo dans le panier, validé côté GraphQL.',
  agents: [
    {
      nom: 'Front panier',
      role: 'Champ et affichage',
      modele: 'sonnet',
      effort: 'medium',
      taches: [{ titre: 'Lire le panier' }, { titre: 'Ajouter le champ', type: 'codage' }, { titre: 'Tester', type: 'test' }],
    },
    {
      nom: 'API promo',
      modele: 'opus',
      effort: 'high',
      taches: ['Lire le schéma', 'Ajouter la mutation', 'Écrire les tests', 'Relire', 'Documenter', 'Vérifier le lint', 'Synthèse'],
    },
  ],
}

function world(on: On, os: Os = WINDOWS) {
  mock.store(on, {})
  mock.env(on, os.env)
  const clock = mock.clock(on, { now: NOW })
  const sent: { text: string; context: readonly string[] }[] = []
  const opened: string[] = []
  let shown = false
  on('prompt.submit', (_$, e) => {
    sent.push({ text: e.text, context: e.context ?? [] })
    return { text: e.text }
  })
  // git : la branche feat/promo ; les fichiers suivis (ls-files) sont ceux que le test met dans `tracked`.
  const tracked: Record<string, string> = {}
  // git diff <blob> <blob> (action diff du cache) : la sortie que le test décide, et les appels reçus.
  const gitDiff = { out: '', calls: [] as string[][] }
  // En fin de flow, ce que le test décide : git status --porcelain -z, git log --name-only -z (fichiers des commits du flow), le préfixe
  // du projet dans le dépôt (rev-parse --show-prefix) et les fichiers marqués que git ne suit pas (ls-files).
  const gitFin = { status: '', diff: '', prefixe: '', nonSuivis: [] as string[] }
  const runs: string[][] = []
  // Les hash git des fichiers (hash-object) et la sortie de tsc, que les tests de la vérification font varier.
  const hashes: Record<string, string> = {}
  const verifRun = { tsc: { exitCode: 0, stdout: '', stderr: '' } }
  on('process.run', (_$, e) => {
    runs.push([...e.argv])
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv.includes('--unified=3')) {
      gitDiff.calls.push([...e.argv])
      return out(gitDiff.out)
    }
    // git ls-files -z -- <fichiers marqués> (fin de flow) : tous suivis, sauf ceux que le test met dans gitFin.nonSuivis.
    if (e.argv.includes('ls-files') && e.argv.includes('--')) return out(e.argv.slice(e.argv.indexOf('--') + 1).filter(p => !gitFin.nonSuivis.includes(p)).map(p => `${p}\0`).join(''))
    if (e.argv.includes('ls-files')) return out(Object.entries(tracked).map(([p, h]) => `100644 ${h.padEnd(40, '0')} 0\t${p}\0`).join(''))
    if (e.argv.includes('--name-only')) return out(gitFin.diff)
    if (e.argv.includes('status')) return out(gitFin.status)
    if (e.argv.includes('log') || e.argv.includes('diff')) return out('')
    if (e.argv.includes('--short')) return out('abc1234\n')
    // git hash-object (manifestes, tests gelés) : le hash que le test décide, sinon un hash fixe.
    if (e.argv.includes('hash-object')) {
      const paths = ((e as unknown as { init?: { stdin?: string } }).init?.stdin ?? '').split('\n').filter(Boolean)
      const list = paths.length ? paths : [e.argv.at(-1)!]
      return out(`${list.map(p => hashes[p] ?? H0).join('\n')}\n`)
    }
    if (e.argv.includes('--show-prefix')) return out(`${gitFin.prefixe}\n`)
    if (e.argv.includes('rev-parse') && !e.argv.includes('--abbrev-ref')) return out(`${COMMIT}\n`)
    // Les commandes de vérification : la sortie de tsc que le test décide (cmd /c sous Windows compris).
    if (e.argv.includes('tsc')) return { value: { ...verifRun.tsc, isStdoutTruncated: false, isStderrTruncated: false } }
    return out('feat/promo\n')
  })
  on('fs.stat', () => ({ value: { realPath: rootOf(os), kind: 'directory' } }) as never)
  // Les dossiers listés (fs.list), par clé diskKey : vides sauf ceux que le test remplit (agents installés).
  const lists: Record<string, { name: string; kind: string }[]> = {}
  on('fs.list', (_$, e) => ({ value: lists[diskKey(e.path)] ?? [] }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200000 } } }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  // Ce que le mod écrit dans son état partagé, dernière valeur par clé (la suite de la chaîne le garde).
  const states: Record<string, unknown> = {}
  on('state.set', (_$, e, next) => {
    const w = e as unknown as { key: string; value: unknown }
    states[w.key] = w.value
    return next(e)
  })
  on('session.messages', () => ({ value: [] }) as never)
  // Le dépôt de la session : le projet du cache.
  on('session.repo', () => ({ value: { root: rootOf(os), remote: null, internal: false, name: 'ui-vel' } }) as never)
  // Un disque en mémoire pour les graphes du cache (~/.claude/revo-flow/graphs) et les sources du projet ;
  // les clés sont celles de diskKey, la même pour un chemin Windows ou macOS.
  const disk: Record<string, string> = {}
  const at = diskKey
  on('fs.read', (_$, e) => (at(e.path) in disk ? { value: disk[at(e.path)]! } : { deny: `ENOENT ${e.path}` }) as never)
  on('fs.write', (_$, e) => {
    disk[at(e.path)] = e.text
    return { value: undefined } as never
  })
  on('fs.exists', (_$, e) => ({ value: at(e.path) in disk }) as never)
  const registered: string[] = []
  on('tool.register', (_$, e) => {
    registered.push((e as unknown as { name: string }).name)
    return { value: { tool: `mcp__revo-flow__${(e as unknown as { name: string }).name}` } } as never
  })
  on('command.register', () => ({ value: { command: 'revo-flow' } }) as never)
  on('agent.register', (_$, e) => ({ value: { agent: `revo-flow:${(e as unknown as { name: string }).name}` } }) as never)
  // Le dialogue ui.ask (outil AskUserQuestion) : la réponse est celle que le test décide ; sans réponse, il reste ouvert.
  const asked: string[] = []
  const notified: string[] = []
  const stopped: string[] = []
  const toasts: string[] = []
  const aborted: string[] = []
  const ctl: { answer: string | undefined; pending: ((a: string) => void) | undefined } = { answer: 'Lancer', pending: undefined }
  // Les surfaces de la session : vide = claude -p (personne à qui demander).
  const surfaces: string[] = ['terminal']
  on('session.surfaces', () => ({ value: [...surfaces] }) as never)
  on('tool.call', (_$, e) => {
    if (e.tool === 'AskUserQuestion') {
      asked.push(JSON.stringify(e))
      // DISMISS : l'utilisateur ferme le dialogue (Échap) ; sans surface, c'est un -p qui ne peut pas demander.
      if (ctl.answer === DISMISS) return { deny: 'dialogue fermé' } as never
      const questions = (e as unknown as { questions: { question: string }[] }).questions
      const reply = (a: string) => ({ result: { questions, answers: { [questions[0]!.question]: a } } as never })
      if (ctl.answer !== undefined) return reply(ctl.answer)
      return new Promise<ReturnType<typeof reply>>(resolve => {
        ctl.pending = a => resolve(reply(a))
      })
    }
    if (e.tool === 'TaskStop') stopped.push(String((e as unknown as { task_id?: string }).task_id))
    // La sortie de l'outil telle que le modèle la lit (Grep, Glob, Bash) : celle que le test passe dans `sortie`.
    const sortie = (e as unknown as { sortie?: unknown }).sortie
    return { result: {} as never, ...(typeof sortie === 'string' ? { text: sortie } : {}) }
  })
  // $.model.complete (Haiku tranche la zone grise) : la réponse que le test décide ; sans réponse, pas de texte.
  const haiku = { reply: undefined as string | undefined, prompts: [] as string[] }
  on('model.complete', (_$, e) => {
    haiku.prompts.push(e.prompt)
    const usage = { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: haiku.reply === undefined ? { isAnswered: false, reason: 'empty-reply', usage } : { isAnswered: true, text: haiku.reply, usage } } as never
  })
  on('ui.notify', (_$, e) => {
    notified.push(e.text)
    return { value: { isSent: true } } as never
  })
  on('ui.toast', (_$, e) => {
    toasts.push((e as unknown as { text: string }).text)
    return { value: undefined } as never
  })
  // La ligne d'état sous le prompt (undefined : retirée) et les redessins demandés.
  const statuses: (string | undefined)[] = []
  let redraws = 0
  on('ui.status', (_$, e) => {
    statuses.push(e.text)
    return { value: undefined } as never
  })
  on('ui.invalidate', () => {
    redraws++
    return { value: undefined } as never
  })
  on('turn.abort', (_$, e) => {
    aborted.push(e.turnId)
    return { value: undefined } as never
  })
  on('ui.panes', () => ({ value: shown ? [{ id: 'revo-flow', title: 'revo-flow', isPlaced: true }] : [] }) as never)
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    shown = true
    return { value: { isPlaced: true } } as never
  })
  on('ui.close', () => {
    shown = false
    return { value: undefined } as never
  })
  // L'état des agents tel que Claude Code le donne : un test le fait évoluer.
  const status: Record<string, string> = {}
  on('agent.list', () => ({ value: Object.entries(status).map(([id, st]) => ({ id, description: id, type: 'general-purpose', status: st })) }) as never)
  const prompts: string[] = []
  // Le type et le modèle de chaque lancement, tels que revo-flow les transmet.
  const spawned: { description: string; subagentType?: string | undefined; model?: string | undefined }[] = []
  on('agent.spawn', (_$, e) => {
    prompts.push(e.prompt)
    spawned.push({ description: e.description, subagentType: e.subagentType, model: e.model })
    const agentId = `a-${e.description.split(' ')[0]!.toLowerCase()}`
    status[agentId] = 'running'
    return { model: e.model ?? 'inherit', agentId } as never
  })
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: '' }))
  // La fin de tour de l'orchestrateur (porte de fin) : sans hook de réglages en dessous, rien à ajouter.
  on('classic.Stop', () => ({}) as never)
  // Ce que l'engine dessinerait sans le mod : une boîte vide.
  on('ui.render', (hook$, e) => h(hook$.ui.resolve(e).Box as never, {}) as never)
  return {
    clock,
    sent,
    opened,
    prompts,
    spawned,
    lists,
    status,
    ctl,
    asked,
    notified,
    stopped,
    toasts,
    aborted,
    registered,
    disk,
    states,
    tracked,
    gitDiff,
    gitFin,
    haiku,
    runs,
    hashes,
    verifRun,
    surfaces,
    statuses,
    redraws: () => redraws,
  }
}

const H0 = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const COMMIT = 'c0ffee0000000000000000000000000000000000'

/** La réponse « dialogue fermé » : ui.ask rejette. */
const DISMISS = '\u0000fermé'

const run = async ($: Engine, args: string) => (await $.command.run({ command: 'revo-flow', args } as never)).text ?? ''

async function launch($: Engine, w: ReturnType<typeof world>) {
  const r = await $.command.run({ command: 'revo-flow', args: 'ajoute un code promo dans le panier avec validation côté API' } as never)
  await w.clock.advance(1)
  await w.clock.settle()
  return r
}

async function drawn($: Engine, surface: 'terminal' | 'desktop', component: 'AbovePrompt' | 'Pane') {
  const ui = await $.ui.mount({
    plugin: 'revo-flow',
    surface,
    component,
    ...(component === 'Pane' ? { requestId: 'revo-flow' } : {}),
    props: { bodyColumns: 100, hasSurvey: false } as never,
  } as never)
  const texts = (await ui.findAll({ text: /./ })).map(x => x.text)
  const svgs = (await ui.findAll({ type: 'Svg' })).map(x => String(x.props.alt ?? ''))
  await ui.unmount()
  return { text: texts.join('\n'), alts: svgs.join('\n'), isEmpty: texts.length === 0 && svgs.length === 0 }
}

const spawn = ($: Engine, description: string) =>
  $.agent.spawn({ prompt: `Mission de ${description}`, description, subagentType: 'general-purpose', provider: { kind: 'model' } } as never)

// ── rapportMarkdown ──────────────────────────────────────────────────────

const task = (title: string, status: 'completed' | 'pending' = 'completed') => ({ title, kind: 'codage', status }) as never
const FLOW: Flow = {
  id: 'f1',
  request: 'ajoute un code promo dans le panier',
  title: 'Code promo panier',
  summary: 'Un champ code promo dans le panier.',
  project: 'ui-vel',
  branch: 'feat/promo',
  phase: 'done',
  startedAt: NOW,
  endedAt: NOW + 192_000,
  agents: [
    { key: 'front-panier', name: 'Front panier', role: '', subagentType: 'general-purpose', model: 'sonnet', effort: 'medium', why: '', status: 'done', tasks: [task('Ajouter le champ'), task('Tester', 'pending')], costUsd: 0.4, tokens: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 } },
    { key: 'api-promo', name: 'API promo', role: '', subagentType: 'general-purpose', model: 'opus', effort: 'high', why: '', status: 'done', tasks: [task('Ajouter la mutation')], costUsd: 1.1, tokens: { input: 2000, output: 800, cacheRead: 0, cacheWrite: 0 }, attempts: 2 },
  ],
} as never
const LEAD: Lead = { modelId: 'claude-opus-5-5', costUsd: 0.3, tokens: { input: 500, output: 200, cacheRead: 0, cacheWrite: 0 } } as never
const ENTRIES: Entry[] = [
  { path: '/r/Basket.vue', rel: 'components/Basket.vue', reason: 'champ code promo', count: 2, at: NOW, by: 'front-panier' },
  { path: '/r/promo.ts', rel: 'api/promo.ts', reason: 'mutation', count: 1, at: NOW, by: 'api-promo', conflict: ['front-panier'] },
  { path: '/r/README.md', rel: 'README.md', reason: 'doc', count: 1, at: NOW },
]
const BASE: RapportInput = { flow: FLOW, lead: LEAD, entries: ENTRIES, date: '2026-10-12 09:03' }

const SECTIONS = ['## Demande et plan', '## Fichiers modifiés', '## Vérification (porte)', "## Critères d'acceptation", '## Architecture', '## Papercuts et trajectoire', '## Score CRAP', '## Durée, coût et tokens']

test('rapportMarkdown : rapport complet, les six sections', () => {
  const md = rapportMarkdown({
    ...BASE,
    verif: { etat: 'non-verifie', tentatives: 2, premierRouge: true, nouvelles: 1, preexistantes: 3, dureeMs: 48_000, triches: 0, accepte: true, criteres: { total: 2, ok: 1 }, crap: { fonctions: 2, nouvelles: 1, preexistantes: 1 } },
    porte: {
      accepte: true,
      resultat: {
        etat: 'rouge',
        le: 'x',
        dureeMs: 48_000,
        commandes: [
          { id: 'typecheck', outil: 'typage', etat: 'ko', dureeMs: 48_000, nouvelles: 1, preexistantes: 3, instables: 0, fichiers: 2 },
          { id: 'lint', outil: 'lint', etat: 'saute', dureeMs: 0, nouvelles: 0, preexistantes: 0, instables: 0, fichiers: 0, note: 'rien à lint' },
        ],
        erreurs: [
          { outil: 'typage', fichier: 'components/Basket.vue', code: 'TS2322', message: 'Type incompatible', ligne: 12, statut: 'nouvelle' },
          { outil: 'crap', fichier: 'api/promo.ts', code: 'CRAP', message: 'valider : CRAP 42', ligne: 8, statut: 'nouvelle' },
          { outil: 'crap', fichier: 'api/old.ts', code: 'CRAP', message: 'ancien : CRAP 35', ligne: 3, statut: 'preexistante' },
        ],
      },
    },
    criteres: [
      { id: 'C1', texte: 'Un code expiré affiche une erreur' },
      { id: 'C2', texte: 'Le total se met à jour' },
    ],
    verdicts: [
      { id: 'C1', verdict: 'ok', preuve: 'test promo.test.ts vert' },
      { id: 'C2', verdict: 'ko', preuve: 'total inchangé' },
    ],
    cache: { injecte: 1200, evites: 8400, net: 7200, lus: 3, completude: 1 },
    web: { etat: 'arrete', commande: 'npm run dev', url: 'http://localhost:3000', captures: [] },
    archi: { verdict: 'ok', preuve: '3 fichiers lus ; Basket.vue sous components/ comme les autres vues ; Promo importé de types/promo.ts' },
    papercuts: [{ id: 'pc-12345678', cible: 'projet', outil: 'npm run lint', quoi: 'lancer le lint', obtenu: 'option --fix refusée', par: 'API promo', flow: 'Code promo panier', le: '2026-10-12T09:00:00Z', vu: 1 }],
    trajectoires: [{ nom: 'API promo', appels: 14, echecs: 2 }],
  })
  for (const s of SECTIONS) expect(md).toContain(s)
  expect(md).not.toMatch(/\*Absent/)
  expect(md).toContain('option --fix refusée')
  expect(md).toContain('| API promo | 14 | 2 |')
  expect(md).toMatch(/^# Rapport : Code promo panier\n/)
  expect(md).toContain('**Demande** : ajoute un code promo dans le panier')
  expect(md).toContain('Sonnet 5.5 · effort medium')
  expect(md).toContain('2/3 tâches faites')
  expect(md).toContain('1. ✓ Ajouter le champ')
  expect(md).toContain('2. ○ Tester')
  // Les fichiers, par agent (« by » ; sans auteur, l'orchestrateur).
  expect(md).toContain('### Front panier (1)')
  expect(md).toContain('- `components/Basket.vue` ×2 : champ code promo')
  expect(md).toContain('⚠ conflit')
  expect(md).toContain('### orchestrateur (1)')
  // La porte.
  expect(md).toContain('non vérifié ✗ · accepté par l\'utilisateur')
  expect(md).toContain('- ✗ `typecheck` : 1 nouvelle · 48 s')
  expect(md).toContain('- – `lint` : sautée (rien à lint)')
  expect(md).toContain('`components/Basket.vue:12` TS2322 Type incompatible')
  expect(md).toContain('Fini rouge sur décision de l\'utilisateur.')
  // Critères et CRAP.
  expect(md).toContain('**1/2 critères ok**')
  expect(md).toContain('- **C1** Un code expiré affiche une erreur : ok ✓')
  expect(md).toContain('> test promo.test.ts vert')
  expect(md).toContain('- **C2** Le total se met à jour : ko ✗')
  expect(md).toContain('2 fonctions au-dessus du seuil : 1 modifiée par le flow, 1 préexistante')
  expect(md).toContain('- ✗ `api/promo.ts:8` valider : CRAP 42')
  expect(md).toContain('- ⚠ `api/old.ts:3` ancien : CRAP 35')
  // Durée, coût, cache.
  expect(md).toContain('**Durée** : 3 m 12 (fini le 2026-10-12 09:03)')
  expect(md).toContain('- API promo : ')
  expect(md).toContain('2 lancements')
  expect(md).toContain('8,4k tokens évités')
})

test('rapportMarkdown : l’écart entre prévu et observé d’un agent est marqué', () => {
  const [front, api] = FLOW.agents
  const observe = (observe: FlowAgent['observe']) => rapportMarkdown({ ...BASE, flow: { ...FLOW, agents: [{ ...front!, observe }, api!] } })
  expect(observe({ modele: 'claude-opus-5-5', effort: 'high' })).toContain('⚠ écart : prévu Sonnet 5.5 medium, observé Opus 5.5 high')
  expect(observe({ modele: 'claude-sonnet-5-5', effort: 'medium' })).not.toContain('⚠ écart')
  expect(observe({ modele: 'claude-sonnet-5-5', effort: 'medium' })).toContain('observé : Sonnet 5.5 medium')
  expect(observe({ modele: 'claude-sonnet-5-5', effort: 'low', propre: true })).toContain('observé : Sonnet 5.5 low (effort propre)')
  expect(rapportMarkdown(BASE)).not.toContain('⚠ écart')
})

test('rapportMarkdown : sans porte, sans critères, sans fichiers ni cache, chaque section dit son absence', () => {
  const md = rapportMarkdown({ ...BASE, entries: [] })
  for (const s of SECTIONS) expect(md).toContain(s)
  expect(md.match(/\*Absent : /g)).toHaveLength(7)
  expect(md).toContain('*Absent : aucun papercut signalé.*')
  expect(md).toContain("*Absent : pas de revue d'architecture pour ce flow.*")
  expect(md).toContain('*Absent : pas de porte de vérification pour ce flow.*')
  expect(md).toContain("*Absent : le plan n'avait pas de critères.*")
  expect(md).toContain('*Absent : pas de score CRAP pour ce flow.*')
  expect(md).toContain('*Absent : aucun fichier modifié pendant ce flow.*')
  expect(md).toContain('*Absent : pas de mesure du cache pour ce flow.*')
  // Une porte désactivée vaut une porte absente.
  expect(rapportMarkdown({ ...BASE, verif: { etat: 'off', tentatives: 0, premierRouge: false, nouvelles: 0, preexistantes: 0, dureeMs: 0, triches: 0 } })).toContain('pas de porte de vérification')
})

// ── Fin de flow, fichier et bouton ───────────────────────────────────────

/** Le flow fini : un fichier du dépôt modifié par « Front panier » (chemin de la machine : le rapport écarte ceux hors du dépôt). */
const finish = async ($: Engine, w: ReturnType<typeof world>, os: Os = WINDOWS, enCours?: () => void) => {
  const { front, api } = await twoRunning($, w)
  // Ce que git voit à la fin se décide après le lancement : la porte a relevé l'état de départ (propre).
  enCours?.()
  await $.tool.call({ tool: 'Edit', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'), agentId: front, tool_use_id: 'u1' } as never)
  for (const id of [front, api]) {
    w.status[id] = 'completed'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'x', reason: 'answer', agentId: id } as never)
    await w.clock.settle()
  }
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
}

async function twoRunning($: Engine, w: ReturnType<typeof world>) {
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = await spawn($, 'Front panier')
  const api = await spawn($, 'API promo')
  return { front: front.agentId!, api: api.agentId! }
}

for (const os of OSES) {
  test(`rapport.md (${os.nom}) : écrit en fin de flow dans ~/.claude/revo-flow/rapports, le bouton du panneau l'ouvre`, async ($, on) => {
    const w = world(on, os)
    // git voit le fichier modifié par l'agent, et un fichier généré par une commande que aucun outil n'a marqué.
    await finish($, w, os, () => {
      w.gitFin.status = ' M components/Basket.vue\0?? api/schema.generated.ts\0'
    })
    const md = w.disk['/Users/x/.claude/revo-flow/rapports/code-promo-panier.md']
    expect(md).toBeDefined()
    expect(md!).toContain('### hors outils (commande ou formateur) (1)\n\n- `api/schema.generated.ts`')
    expect(w.notified.join('\n')).toContain('2 fichiers')
    expect(md!).toMatch(/^# Rapport : Code promo panier\n/)
    expect(md!).toContain('## Fichiers modifiés')
    expect(md!).toContain('### Front panier (1)')
    expect(md!).toContain('*Absent : pas de porte de vérification pour ce flow.*')
    // Without a vault: no « Coffre » section.
    expect(md!).not.toContain('## Coffre')
    const path = (w.states.flow as Flow).rapportFile
    expect(path && diskKey(path)).toBe('/Users/x/.claude/revo-flow/rapports/code-promo-panier.md')
    for (const surface of ['terminal', 'desktop'] as const) {
      w.runs.length = 0
      const ui = await $.ui.mount({ plugin: 'revo-flow', surface, component: 'Pane', requestId: 'revo-flow', props: { bodyColumns: 100 } as never } as never)
      await ui.press({ key: 'rapport-done' })
      await ui.unmount()
      const opener = w.runs.find(r => r[0] === 'open' || r[0] === 'cmd')
      expect(opener).toEqual(
        os === WINDOWS
          ? ['cmd', '/c', 'start', '', 'C:\\Users\\x\\.claude\\revo-flow\\rapports\\code-promo-panier.md']
          : ['open', '/Users/x/.claude/revo-flow/rapports/code-promo-panier.md'],
      )
    }
  })
}

test('rapport.md : un fichier marqué commité pendant le flow (git status vide) reste listé grâce au diff depuis le commit de départ', async ($, on) => {
  const w = world(on)
  await finish($, w, WINDOWS, () => {
    w.gitFin.diff = 'components/Basket.vue\0'
  })
  const md = w.disk['/Users/x/.claude/revo-flow/rapports/code-promo-panier.md']!
  expect(md).toContain('### Front panier (1)\n\n- `components/Basket.vue`')
  expect(md).not.toContain('identique au départ')
  // Les commits du flow seulement : sans merge, sur la branche, depuis le début du flow (un pull n'en fait pas partie).
  expect(w.runs.some(r => r.includes('log') && r.includes('--no-merges') && r.includes('--first-parent') && r.some(a => a.startsWith('--since=')) && r.includes(`${COMMIT}..HEAD`))).toBe(true)
})

test('rapport.md : un fichier marqué que git ne suit pas (ignoré) reste listé, sans mention « identique »', async ($, on) => {
  const w = world(on)
  await finish($, w, WINDOWS, () => {
    w.gitFin.nonSuivis = ['components/Basket.vue']
  })
  const md = w.disk['/Users/x/.claude/revo-flow/rapports/code-promo-panier.md']!
  expect(md).toContain('### Front panier (1)\n\n- `components/Basket.vue`')
  expect(md).not.toContain('identique au départ')
})

test('rapport.md : projet dans un sous-dossier du dépôt, les chemins de git ramenés au projet', async ($, on) => {
  const w = world(on)
  await finish($, w, WINDOWS, () => {
    w.gitFin.prefixe = 'front/'
    w.gitFin.status = ' M front/components/Basket.vue\0 M back/serveur.ts\0'
  })
  const md = w.disk['/Users/x/.claude/revo-flow/rapports/code-promo-panier.md']!
  expect(md).toContain('### Front panier (1)\n\n- `components/Basket.vue`')
  expect(md).not.toContain('serveur.ts')
  expect(md).not.toContain('hors outils')
})

test('rapport.md : un fichier marqué que git voit identique au départ (status et diff vides) est écarté, avec sa mention', async ($, on) => {
  const w = world(on)
  await finish($, w)
  const md = w.disk['/Users/x/.claude/revo-flow/rapports/code-promo-panier.md']!
  expect(md).toContain('*Absent : aucun fichier modifié pendant ce flow (1 fichier marqué par les outils mais identique au départ selon git, non listé).*')
})

test('rapport.md : pas de bouton tant que le flow n’a pas fini', async ($, on) => {
  const w = world(on)
  await twoRunning($, w)
  const pane = await drawn($, 'terminal', 'Pane')
  expect(pane.text).not.toMatch(/rapport\.md/)
  expect((w.states.flow as Flow).rapportFile).toBeUndefined()
})

test('flow arrêté : pas de rapport', async ($, on) => {
  const w = world(on)
  await twoRunning($, w)
  await $.turn.start({ turnId: 'lead-1' } as never)
  const ui = await $.ui.mount({ plugin: 'revo-flow', surface: 'terminal', component: 'Pane', requestId: 'revo-flow', props: { bodyColumns: 100 } as never } as never)
  w.ctl.answer = 'Arrêter'
  await ui.press({ key: 'stop-all' })
  await ui.unmount()
  await w.clock.settle()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 'lead-1', reason: 'aborted' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/arrêté/)
  expect(Object.keys(w.disk).filter(k => k.includes('/rapports/'))).toEqual([])
})

// ── La preuve web dans la section critères ───────────────────────────────

const CRITERES = [
  { id: 'C1', texte: 'Le champ code promo s’affiche' },
  { id: 'C2', texte: 'Un code expiré affiche une erreur' },
] as never
const VERDICTS = [
  { id: 'C1', verdict: 'ok', preuve: 'capture-1', web: true },
  { id: 'C2', verdict: 'ok', preuve: 'test' },
] as never
const WIN_CAPTURE = 'C:\\r\\sorties\\capture-2.png.txt'
const WEB: WebView = { etat: 'pret', commande: 'npm run dev', url: 'http://localhost:3000', captures: ['/r/sorties/capture-1.png', WIN_CAPTURE] }
const avecWeb = (web?: WebView) => rapportMarkdown({ ...BASE, criteres: CRITERES, verdicts: VERDICTS, web })

test('rapportMarkdown : preuve web prête, deux captures et un verdict web', () => {
  const md = avecWeb(WEB)
  expect(md).toContain('ok ✓ · preuve web')
  expect(md).toContain('**C2** Un code expiré affiche une erreur : ok ✓\n')
  expect(md).toContain(`**Preuve web** : serveur « npm run dev » sur http://localhost:3000 (démarré par revo-flow), 2 captures : [capture-1.png](</r/sorties/capture-1.png>), [capture-2.png.txt](<${WIN_CAPTURE}>)`)
  expect(avecWeb({ ...WEB, existant: true, captures: [] })).toContain('(déjà en marche), aucune capture')
  expect(avecWeb({ ...WEB, etat: 'arrete' })).toContain('**Preuve web** : serveur « npm run dev »')
})

test('rapportMarkdown : preuve mobile (v3.1) prête avec captures, verdict mobile ; elle remplace le paragraphe web ; refusée, en erreur, en cours', () => {
  const verdicts = [{ id: 'C1', verdict: 'ko' as const, preuve: 'SM A515F : 1 débordement ; capture 1', mobile: true }, { id: 'C2', verdict: 'ok' as const, preuve: 'vitest → ok' }]
  const mobile = { etat: 'pret' as const, framework: 'Flutter', appareil: 'SM A515F (téléphone branché, Android 13 (API 33))', commande: 'flutter run -d 192.168.1.13:40481', captures: ['/r/sorties/capture-1.png'] }
  const md = rapportMarkdown({ ...BASE, criteres: CRITERES, verdicts, web: { etat: 'non-demande', captures: [] }, mobile })
  expect(md).toContain('ko ✗ · preuve mobile')
  expect(md).toContain('**Preuve mobile** : app Flutter « flutter run -d 192.168.1.13:40481 » sur SM A515F (téléphone branché, Android 13 (API 33)), 1 capture : [capture-1.png](</r/sorties/capture-1.png>)')
  expect(md).not.toContain('**Preuve web**')
  expect(rapportMarkdown({ ...BASE, criteres: CRITERES, verdicts, mobile: { ...mobile, etat: 'arrete', emulateurLance: true, captures: [] } })).toContain('(émulateur démarré par revo-flow), aucune capture')
  expect(rapportMarkdown({ ...BASE, criteres: CRITERES, verdicts, mobile: { etat: 'refuse', captures: [] } })).toContain('**Preuve mobile** : app non lancée (choix de l’utilisateur)')
  expect(rapportMarkdown({ ...BASE, criteres: CRITERES, verdicts, mobile: { etat: 'erreur', captures: [], note: 'aucun appareil' } })).toContain('**Preuve mobile** : l’app n’a pas été lancée : aucun appareil')
  expect(rapportMarkdown({ ...BASE, criteres: CRITERES, verdicts, mobile: { etat: 'installation', captures: [] } })).toContain('**Preuve mobile** : app en cours de lancement')
  // Non demandée : le paragraphe web reprend sa place.
  expect(rapportMarkdown({ ...BASE, criteres: CRITERES, verdicts, mobile: { etat: 'non-demande', captures: [] } })).toContain('**Preuve web**')
})

test('rapportMarkdown : preuve web refusée, en erreur, en cours ou absente', () => {
  expect(avecWeb({ etat: 'refuse', captures: [] })).toContain('**Preuve web** : serveur non démarré (choix de l’utilisateur) : les critères web sont non vérifiables')
  expect(avecWeb({ etat: 'erreur', captures: [], note: 'port occupé' })).toContain('**Preuve web** : le serveur n’a pas démarré : port occupé')
  expect(avecWeb({ etat: 'demarrage', captures: [] })).toContain('**Preuve web** : serveur en cours de démarrage')
  expect(avecWeb({ etat: 'question', captures: [] })).toContain('serveur en cours de démarrage')
  expect(avecWeb(undefined)).toContain('**Preuve web** : *Absent : le vérificateur n’a pas demandé le navigateur.*')
  expect(avecWeb({ etat: 'non-demande', captures: [] })).toContain('le vérificateur n’a pas demandé le navigateur')
})

test('rapportMarkdown : sans critères, rien n’est ajouté pour le web', () => {
  const md = rapportMarkdown({ ...BASE, web: WEB })
  expect(md).not.toContain('Preuve web')
  expect(md).toContain("*Absent : le plan n'avait pas de critères.*")
})

test('rapportMarkdown : la revue d’architecture, conforme, ko avec sa preuve, ou terminée sans', () => {
  expect(rapportMarkdown({ ...BASE, archi: { verdict: 'ok', preuve: 'rien à redire' } })).toContain('## Architecture\n\n**Revue du vérificateur** : conforme ✓\n> rien à redire')
  expect(rapportMarkdown({ ...BASE, archi: { verdict: 'ko', preuve: 'lib/x.ts redéfinit Panier (types/cart.ts:3)' } })).toContain('**Revue du vérificateur** : ko ✗\n> lib/x.ts redéfinit Panier (types/cart.ts:3)')
  expect(rapportMarkdown({ ...BASE, archi: { verdict: 'passee' } })).toContain('terminé sans revue (décision de l’utilisateur)')
})

// ── v4 : « En clair », périmètre, budget, fichiers hors dépôt ────────────

const cmd = (id: string, etat: 'ok' | 'ko' | 'erreur' | 'saute', note?: string) =>
  ({ id, outil: 'tests', etat, dureeMs: 1000, nouvelles: 0, preexistantes: 0, instables: 0, fichiers: 1, note }) as never
const porteAvec = (...commandes: unknown[]) => ({ resultat: { etat: 'vert', le: 'x', dureeMs: 1, commandes, erreurs: [] } }) as unknown as NonNullable<RapportInput['porte']>
const VERIF_OK: VerifJournal = { etat: 'verifie', tentatives: 1, premierRouge: false, nouvelles: 0, preexistantes: 0, dureeMs: 1000, triches: 0 }

test('enClair : trois lignes ; changé, vérifié (vert), non vérifié (rien à signaler)', () => {
  const lines = enClair({
    ...BASE,
    verif: VERIF_OK,
    porte: porteAvec(cmd('lint', 'ok'), cmd('typecheck', 'ok')),
    criteres: [{ id: 'C1', texte: 'a' }, { id: 'C2', texte: 'b' }],
    verdicts: [{ id: 'C1', verdict: 'ok', preuve: 'x' }, { id: 'C2', verdict: 'ok', preuve: 'y' }],
    archi: { verdict: 'ok' },
    web: { etat: 'arrete', captures: ['/c/capture-1.png', '/c/capture-2.png'] },
  })
  expect(lines).toEqual([
    'Changé : 3 fichiers, 2 agents : Code promo panier',
    'Vérifié : porte verte (lint, typecheck), critères 2/2, revue d\'architecture, preuve web (2 captures).',
    'Non vérifié : rien à signaler.',
  ])
})

test('enClair : le non vérifié réunit critères, commandes en panne ou sautées, architecture, exceptions et flow arrêté', () => {
  const lines = enClair({
    ...BASE,
    flow: { ...FLOW, isStopped: true },
    verif: { ...VERIF_OK, etat: 'non-verifie', accepte: true, triches: 2 },
    porte: { ...porteAvec(cmd('flutter-test', 'erreur', 'délai dépassé'), cmd('crap', 'saute', 'rien à mesurer'), cmd('lint', 'ko'), cmd('tsc', 'ok')), accepte: true, gelesModifies: [{ p: 't.ts', par: 'x', decision: 'accepte' }] },
    criteres: [{ id: 'C1', texte: 'a' }, { id: 'C2', texte: 'b' }, { id: 'C3', texte: 'c' }, { id: 'C4', texte: 'd' }],
    verdicts: [{ id: 'C1', verdict: 'ko', preuve: 'x' }, { id: 'C2', verdict: 'non-verifiable', preuve: 'y' }, { id: 'C3', verdict: 'ok', preuve: 'z' }],
    archi: { verdict: 'ko' },
  })
  // v3.14 : une porte sans erreur mais tenue rouge par des triches ou un garde-fou n'est pas « porte verte ».
  expect(lines[1]).toBe('Vérifié : commandes vertes de la porte (tsc), critères 1/4.')
  expect(enClair({ ...BASE, verif: VERIF_OK, porte: porteAvec(cmd('tsc', 'ok')) })[1]).toBe('Vérifié : porte verte (tsc).')
  // Revue de la PR #5 : sur une porte rouge, « porte verte » ne s'écrit pas ; seules les commandes vertes sont nommées.
  const rouge = porteAvec(cmd('lint', 'ko'), cmd('tsc', 'ok'))
  rouge.resultat = { ...rouge.resultat!, etat: 'rouge' }
  expect(enClair({ ...BASE, verif: { ...VERIF_OK, etat: 'non-verifie' }, porte: rouge })[1]).toBe('Vérifié : commandes vertes de la porte (tsc).')
  const nv = lines[2]!
  for (const part of ['flow arrêté', 'fini rouge sur décision de l\'utilisateur', '2 triches détectées', '1 test gelé modifié, accepté', 'flutter-test : délai dépassé', 'crap : rien à mesurer', 'lint : ko', 'C1 ko', 'C2 non vérifiable', 'C4 sans verdict', 'revue d\'architecture ko'])
    expect(nv).toContain(part)
  expect(nv).not.toContain('C3')
  expect(lines).toHaveLength(3)
})

test('enClair : sans porte ni revue d\'architecture, ils sont dits non vérifiés ; rien de prouvé', () => {
  const lines = enClair(BASE)
  expect(lines[1]).toBe('Vérifié : rien de prouvé.')
  expect(lines[2]).toBe('Non vérifié : pas de porte de vérification ; pas de revue d\'architecture.')
  expect(enClair({ ...BASE, archi: { verdict: 'passee' }, verif: VERIF_OK })[2]).toContain('revue d\'architecture terminé sans revue')
})

test('rapportMarkdown : « En clair » juste après l\'en-tête, avant le plan', () => {
  const md = rapportMarkdown(BASE)
  expect(md.indexOf('## En clair')).toBeGreaterThan(md.indexOf('**Fin**'))
  expect(md.indexOf('## En clair')).toBeLessThan(md.indexOf('## Demande et plan'))
  expect(md).toContain('Changé : 3 fichiers, 2 agents : Code promo panier  \nVérifié : rien de prouvé.  \nNon vérifié :')
})

test('rapportMarkdown : « Périmètre » après les fichiers modifiés, et « dont 1 hors plan » dans En clair', () => {
  const md = rapportMarkdown({ ...BASE, horsPlan: [{ agent: 'promo-ui', fichiers: ['README.md'] }] })
  expect(md).toContain('## Périmètre\n\nHors plan, touché quand même : README.md (agent promo-ui)\n')
  // Un fichier hors plan qui n'est plus dans la liste (remis à l'identique) n'est pas compté.
  expect(rapportMarkdown({ ...BASE, horsPlan: [{ agent: 'promo-ui', fichiers: ['locales/fr.json'] }] })).toContain('Changé : 3 fichiers, 2 agents')
  expect(md.indexOf('## Périmètre')).toBeGreaterThan(md.indexOf('## Fichiers modifiés'))
  expect(md.indexOf('## Périmètre')).toBeLessThan(md.indexOf('## Vérification (porte)'))
  expect(md).toContain('3 fichiers (dont 1 hors plan)')
})

test('rapportMarkdown : sans champs nouveaux ou avec des champs vides, rien de plus (pas de Périmètre ni de Budget)', () => {
  const base = rapportMarkdown(BASE)
  expect(base).not.toContain('## Périmètre')
  expect(base).not.toContain('**Budget**')
  expect(rapportMarkdown({ ...BASE, horsPlan: [], budget: undefined })).toBe(base)
  // Les sections existantes sont inchangées : tout ce qui suit « En clair » est le rapport d'avant.
  const apres = base.slice(base.indexOf('## Demande et plan'))
  for (const s of SECTIONS) expect(apres).toContain(s)
  expect(apres).toContain('**Tokens** : 5k\n\n- orchestrateur')
})

test('rapportMarkdown : budget estimé, plafond, réel ; plafond atteint ; sans plafond ; mention d\'honnêteté', () => {
  const usd = (eur: number) => eur / 0.92
  const md = rapportMarkdown({ ...BASE, budget: { estime: usd(0.9), plafond: usd(1.8), reel: usd(1.12), atteint: false } })
  expect(md).toContain('**Budget** : estimé 0,90 € · plafond 1,80 € · réel 1,12 €')
  expect(md).not.toContain('plafond atteint')
  expect(md).toContain('estimation côté client')
  expect(md.indexOf('**Budget**')).toBeGreaterThan(md.indexOf('## Durée, coût et tokens'))
  expect(rapportMarkdown({ ...BASE, budget: { estime: usd(0.9), plafond: usd(1.8), reel: usd(1.9), atteint: true } })).toContain('réel 1,90 € · plafond atteint')
  expect(rapportMarkdown({ ...BASE, budget: { estime: usd(0.9), reel: usd(1), atteint: false } })).toContain('estimé 0,90 € · sans plafond · réel 1,00 €')
})

test('rapportMarkdown : les fichiers hors du dépôt (scratchpad, hors racine) ne sont pas listés', () => {
  const entries: Entry[] = [
    ...ENTRIES,
    { path: '/tmp/claude/scratchpad/notes.txt', rel: 'claude/scratchpad/notes.txt', reason: '', count: 1, at: NOW, by: 'api-promo' },
    { path: '/autre/worktree/x.ts', rel: 'worktree/x.ts', reason: '', count: 1, at: NOW },
  ]
  // Sans racine : seuls les scratchpads sont écartés.
  const sansRacine = rapportMarkdown({ ...BASE, entries })
  expect(sansRacine).not.toContain('notes.txt')
  expect(sansRacine).toContain('worktree/x.ts')
  // Avec la racine : tout ce qui n'y est pas.
  const md = rapportMarkdown({ ...BASE, entries, racine: '/r/' })
  expect(md).not.toContain('worktree/x.ts')
  expect(md).toContain('*2 fichiers hors du dépôt non listés.*')
  expect(md).toContain('Changé : 3 fichiers')
  // Windows : barres inverses, casse de la lettre de lecteur.
  const win: Entry[] = [{ path: 'C:\\Dev\\app\\a.ts', rel: 'a.ts', reason: '', count: 1, at: NOW }, { path: 'D:\\x\\b.ts', rel: 'x/b.ts', reason: '', count: 1, at: NOW }]
  const w = rapportMarkdown({ ...BASE, entries: win, racine: 'c:\\dev\\app' })
  expect(w).toContain('`a.ts`')
  expect(w).not.toContain('b.ts')
  expect(rapportMarkdown({ ...BASE, entries: [win[1]!], racine: 'C:\\Dev\\app' })).toContain('*Absent : aucun fichier modifié pendant ce flow.*\n*1 fichier hors du dépôt non listé.*')
})

test('rapportMarkdown : « Papercuts et trajectoire » entre Architecture et Score CRAP, un seul titre', () => {
  const md = rapportMarkdown(BASE)
  const [a, p, c] = ['## Architecture', '## Papercuts et trajectoire', '## Score CRAP'].map(h => md.indexOf(h))
  expect(a).toBeGreaterThan(-1)
  expect(p).toBeGreaterThan(a!)
  expect(c).toBeGreaterThan(p!)
  expect(md.match(/## Papercuts et trajectoire/g)).toHaveLength(1)
})

const NOTE_FLOW = '/Users/x/Obsidian/Cerveau/revo-flow/Flows/2026-10-12 Code promo.md'

test('rapportMarkdown : sans coffre, pas de section « Coffre » : le rapport reste celui de la 3.8.0', () => {
  const md = rapportMarkdown(BASE)
  expect(md).not.toContain('## Coffre')
  expect(rapportMarkdown({ ...BASE, coffre: undefined })).toBe(md)
  expect(md.split('\n').filter(l => l.startsWith('## '))).toEqual(['## En clair', ...SECTIONS])
})

test('rapportMarkdown : « Coffre » entre Papercuts et Score CRAP : notes servies, tokens injectés, lien vers la note de flow', () => {
  const md = rapportMarkdown({ ...BASE, coffre: { servies: ['Supabase', 'Router'], injecte: 1234, ecrite: NOTE_FLOW } })
  const [p, k, c] = ['## Papercuts et trajectoire', '## Coffre', '## Score CRAP'].map(h => md.indexOf(`\n${h}\n`))
  expect(k).toBeGreaterThan(p!)
  expect(c).toBeGreaterThan(k!)
  expect(md).toContain(`## Coffre\n\n**Notes servies** : 2 (Supabase, Router)  \n**Tokens injectés** : ${fmt(1234)}  \n**Note de flow** : [2026-10-12 Code promo.md](<${NOTE_FLOW}>)\n`)
})

test('rapportMarkdown : « Coffre » donne la raison : filet, lecture seule, coffre illisible, flow arrêté, écriture ratée', () => {
  const ligne = (coffre: NonNullable<RapportInput['coffre']>) => rapportMarkdown({ ...BASE, coffre }).split('\n').find(l => l.startsWith('**Note de flow**'))
  expect(ligne({ servies: [], injecte: 0, ecrite: NOTE_FLOW, raison: 'filet' })).toBe(`**Note de flow** : [2026-10-12 Code promo.md](<${NOTE_FLOW}>) (filet : pas de noter, du calculé seul)`)
  expect(ligne({ servies: [], injecte: 0, raison: 'lecture-seule' })).toBe('**Note de flow** : non écrite (coffre en lecture seule)')
  expect(ligne({ servies: [], injecte: 0, raison: 'illisible' })).toBe('**Note de flow** : non écrite (coffre illisible)')
  expect(ligne({ servies: [], injecte: 0, raison: 'arrete' })).toBe('**Note de flow** : non écrite (flow arrêté)')
  expect(ligne({ servies: [], injecte: 0, raison: 'erreur', erreur: 'EACCES' })).toBe('**Note de flow** : non écrite (écriture ratée : EACCES)')
  expect(rapportMarkdown({ ...BASE, coffre: { servies: [], injecte: 0, raison: 'arrete' } })).toContain('**Notes servies** : aucune  ')
})

test('journal : coffre { servies, injecte, ecrite } absent sans coffre ; cheminRapport, celui que la note de flow cite', () => {
  expect(coffreField(undefined)).toEqual({})
  expect(coffreField({ servies: ['a', 'b'], injecte: 50, ecrite: NOTE_FLOW })).toEqual({ coffre: { servies: 2, injecte: 50, ecrite: NOTE_FLOW } })
  expect(coffreField({ servies: [], injecte: 0, raison: 'lecture-seule' })).toEqual({ coffre: { servies: 0, injecte: 0, ecrite: null } })
  expect(cheminRapport(undefined, FLOW)).toBe(undefined)
  expect(cheminRapport('C:\\Users\\x', { title: 'Code promo !' })).toBe('C:/Users/x/.claude/revo-flow/rapports/code-promo.md')
  expect(cheminRapport('/Users/x', { title: '!!' })).toBe('/Users/x/.claude/revo-flow/rapports/rapport.md')
})

const DECLENCHEMENTS: GardeDeclenchement[] = [
  { famille: 'secrets', motif: 'lecture du fichier de secrets « .env »', agent: 'Front panier', refuse: true },
  { famille: 'destructif', motif: '« git push --force » réécrit l\'historique distant', agent: 'orchestrateur', refuse: false },
  { famille: 'hors-depot', motif: 'écriture hors du dépôt : « /tmp/x.txt »', agent: 'API promo', refuse: false },
  { famille: 'secrets', motif: 'lecture du fichier de secrets « id_rsa »', agent: 'API promo', refuse: true },
]

test('rapportMarkdown : « Garde-fous » liste famille, motif, agent et sort, entre Périmètre et Vérification ; absente sans déclenchement', () => {
  const md = rapportMarkdown({ ...BASE, flow: { ...FLOW, garde: DECLENCHEMENTS } })
  expect(md).toContain('## Garde-fous\n\n- secrets, refusé : lecture du fichier de secrets « .env » (agent Front panier)\n')
  expect(md).toContain("- destructif, signalé (passé) : « git push --force » réécrit l'historique distant (agent orchestrateur)")
  expect(md).toContain('- hors dépôt, signalé (passé) : écriture hors du dépôt : « /tmp/x.txt » (agent API promo)')
  expect(md.indexOf('## Garde-fous')).toBeGreaterThan(md.indexOf('## Fichiers modifiés'))
  expect(md.indexOf('## Garde-fous')).toBeLessThan(md.indexOf('## Vérification (porte)'))
  expect(rapportMarkdown({ ...BASE, flow: { ...FLOW, garde: [] } })).toBe(rapportMarkdown(BASE))
  expect(rapportMarkdown(BASE)).not.toContain('Garde-fous')
})

test('journal : garde { avertis, refus par famille } compte les appels signalés et les refus', () => {
  expect(gardeJournal(undefined)).toEqual({ avertis: 0, refus: { secrets: 0, destructif: 0, horsDepot: 0 } })
  expect(gardeJournal(DECLENCHEMENTS)).toEqual({ avertis: 2, refus: { secrets: 2, destructif: 0, horsDepot: 0 } })
  expect(gardeJournal([{ famille: 'hors-depot', motif: 'm', agent: 'a', refuse: true }, { famille: 'destructif', motif: 'm', agent: 'a', refuse: true }]).refus).toEqual({ secrets: 0, destructif: 1, horsDepot: 1 })
})

// ── Fichiers modifiés selon git (v3.11) : les marques des outils (ENTRIES : Basket.vue, promo.ts, README.md sous /r) confrontées à git ──

const st = (x: string, y: string, p: string, from?: string): StatusEntry => ({ x, y, p, ...(from ? { from } : {}) })
const gitDe = (statut: StatusEntry[], depart: string[] = []): EtatGit => ({ statut, depart: new Set(depart) })
const TOUS = [st(' ', 'M', 'Basket.vue'), st(' ', 'M', 'promo.ts'), st(' ', 'M', 'README.md')]

test('rapportMarkdown : un fichier changé hors des outils (commande, formateur) est listé dans son groupe et signalé dans En clair (C2)', () => {
  const git = gitDe([...TOUS, st('?', '?', 'api/schema.generated.ts'), st(' ', 'M', 'lib/format.ts')])
  const md = rapportMarkdown({ ...BASE, racine: '/r', git })
  expect(md).toContain('**5 fichiers**\n')
  expect(md).toContain('### hors outils (commande ou formateur) (2)\n\n- `api/schema.generated.ts`\n- `lib/format.ts`\n')
  // Les groupes par agent restent ce qu'ils étaient ; le groupe hors outils vient après.
  expect(md).toContain('### Front panier (1)\n\n- `components/Basket.vue` ×2 : champ code promo')
  expect(md.indexOf('### hors outils')).toBeGreaterThan(md.indexOf('### orchestrateur'))
  expect(md).toContain('Changé : 5 fichiers (dont 2 hors outils), 2 agents : Code promo panier')
  expect(md).not.toContain('git indisponible')
  expect(enClair({ ...BASE, racine: '/r', git })[0]).toBe('Changé : 5 fichiers (dont 2 hors outils), 2 agents : Code promo panier')
  // Avec les fichiers hors plan : les deux comptes se suivent.
  expect(enClair({ ...BASE, racine: '/r', git, horsPlan: [{ agent: 'promo-ui', fichiers: ['README.md'] }] })[0]).toContain('(dont 2 hors outils, 1 hors plan)')
})

test('rapportMarkdown : un fichier marqué mais identique au départ selon git n’est pas listé ni compté, une mention le dit (C3)', () => {
  const git = gitDe([st(' ', 'M', 'Basket.vue'), st(' ', 'M', 'promo.ts')])
  const md = rapportMarkdown({ ...BASE, racine: '/r', git })
  expect(md).toContain('**2 fichiers** (1 fichier marqué par les outils mais identique au départ selon git, non listé)')
  expect(md).not.toContain('README.md')
  expect(md).toContain('Changé : 2 fichiers, 2 agents')
  expect(md).not.toContain('### orchestrateur')
  // Deux fichiers écartés : le pluriel s'accorde.
  expect(rapportMarkdown({ ...BASE, racine: '/r', git: gitDe([st(' ', 'M', 'Basket.vue')]) })).toContain('(2 fichiers marqués par les outils mais identiques au départ selon git, non listés)')
  // Tout est identique : la section le dit, avec la mention.
  expect(rapportMarkdown({ ...BASE, racine: '/r', git: gitDe([]) })).toContain('*Absent : aucun fichier modifié pendant ce flow (3 fichiers marqués par les outils mais identiques au départ selon git, non listés).*')
  // Déjà sale au départ et marqué : il reste listé.
  expect(rapportMarkdown({ ...BASE, racine: '/r', git: gitDe([st(' ', 'M', 'Basket.vue'), st(' ', 'M', 'promo.ts')], ['README.md']) })).toContain('- `README.md` : doc')
})

test('rapportMarkdown : git absent ou en échec, la liste des outils comme avant, avec la mention (C4)', () => {
  const md = rapportMarkdown({ ...BASE, racine: '/r', git: null })
  expect(md).toContain('**3 fichiers** (liste des outils : git indisponible)')
  expect(md).toContain('- `README.md` : doc')
  expect(md).toContain('Changé : 3 fichiers, 2 agents')
  // Pas de racine : git ne peut pas être comparé aux chemins des outils, même repli.
  expect(rapportMarkdown({ ...BASE, git: gitDe([]) })).toContain('(liste des outils : git indisponible)')
  // Pas de porte, donc pas de départ à comparer : la mention le dit.
  expect(rapportMarkdown({ ...BASE, racine: '/r', git: 'sans-depart' })).toContain('**3 fichiers** (liste des outils : départ inconnu)')
  // Rien de demandé à git : le rapport d'avant, sans mention.
  const sans = rapportMarkdown({ ...BASE, racine: '/r' })
  expect(sans).toContain('**3 fichiers**\n')
  expect(sans).not.toContain('git indisponible')
  expect(rapportMarkdown({ ...BASE, racine: '/r', entries: [], git: null })).toContain('*Absent : aucun fichier modifié pendant ce flow (liste des outils : git indisponible).*')
})

test('rapportMarkdown : une suppression et un renommage, vus par git', () => {
  const git = gitDe([st(' ', 'D', 'promo.ts'), st('R', ' ', 'lib/nouveau.ts', 'lib/ancien.ts'), st(' ', 'D', 'lib/mort.ts'), st(' ', 'M', 'Basket.vue'), st(' ', 'M', 'README.md')])
  const md = rapportMarkdown({ ...BASE, racine: '/r', git })
  // Marqué puis supprimé : toujours listé, dit supprimé ; groupe de son agent.
  expect(md).toContain('- `api/promo.ts` : mutation (supprimé) ⚠ conflit')
  // Hors outils : le renommage garde un seul chemin (l'arrivée), la suppression se dit.
  expect(md).toContain('- `lib/mort.ts` (supprimé)')
  expect(md).toContain('- `lib/nouveau.ts` (renommé depuis `lib/ancien.ts`)')
  expect(md).not.toContain('- `lib/ancien.ts`')
  expect(md).toContain('Changé : 5 fichiers (dont 2 hors outils)')
})

test('fichiersRapport : les chemins marqués sont comparés à git relatifs à la racine, sans casse sous Windows ; hors dépôt écartés', () => {
  const win: Entry[] = [{ path: 'C:\\Dev\\app\\src\\a.ts', rel: 'src/a.ts', reason: '', count: 1, at: NOW }, { path: 'D:\\x\\b.ts', rel: 'x/b.ts', reason: '', count: 1, at: NOW }]
  const r = fichiersRapport({ entries: win, racine: 'c:\\dev\\app', git: gitDe([st(' ', 'M', 'src/a.ts')]) })
  expect(r.fichiers.map(f => [f.rel, f.p, f.horsOutils])).toEqual([['src/a.ts', 'src/a.ts', false]])
  expect(r.identiques).toBe(0)
  const ecarte = fichiersRapport({ entries: win, racine: 'c:\\dev\\app', git: gitDe([]) })
  expect(ecarte).toEqual({ fichiers: [], identiques: 1, indisponible: false })
})

// ── Le bloc revo-flow:bilan (v3.13) ──────────────────────────────────────

const VERT: VerifJournal = { etat: 'verifie', tentatives: 1, premierRouge: false, nouvelles: 0, preexistantes: 0, dureeMs: 9_000, triches: 0 }
const commande = (id: string, outil: string, etat: string, note?: string) => ({ id, outil, etat, dureeMs: 1, nouvelles: 0, preexistantes: 0, instables: 0, fichiers: 0, ...(note ? { note } : {}) }) as never
const porteDe = (...commandes: never[]) => ({ resultat: { etat: 'vert' as const, le: 'x', dureeMs: 1, commandes, erreurs: [] } })
/** La dernière ligne du rapport, et le JSON qu'elle porte. */
const blocDe = (md: string) => {
  const last = md.trimEnd().split('\n').at(-1)!
  return { last, json: JSON.parse(/^<!-- revo-flow:bilan (\{.*\}) -->$/.exec(last)?.[1] ?? 'null') as Record<string, unknown> }
}

test('rapportMarkdown : le bloc revo-flow:bilan est la dernière ligne, une seule, invisible, et porte le bilan du flow', () => {
  const md = rapportMarkdown({
    ...BASE,
    version: '3.13.0',
    verif: { ...VERT, triches: 2 },
    porte: porteDe(commande('typecheck', 'typage', 'ok'), commande('crap', 'qualite', 'saute', 'aucun fichier analysable')),
    criteres: [{ id: 'C1', texte: 'a' }, { id: 'C2', texte: 'b' }, { id: 'C3', texte: 'c' }, { id: 'C4', texte: 'd' }],
    verdicts: [{ id: 'C1', verdict: 'ok', preuve: '' }, { id: 'C2', verdict: 'non-verifiable', preuve: '' }, { id: 'C3', verdict: 'ko', preuve: '' }],
    archi: { verdict: 'ok' },
    mobile: { etat: 'arrete', captures: [] } as never,
  })
  const { last, json } = blocDe(md)
  expect(md.match(/revo-flow:bilan/g)).toHaveLength(1)
  expect(md.endsWith(`${last}\n`)).toBe(true)
  expect(json).toEqual({
    v: 1,
    version: '3.13.0',
    projet: 'ui-vel',
    fin: new Date(NOW + 192_000).toISOString(),
    leger: false,
    porte: 'verte',
    porteAveugle: false,
    criteres: { total: 4, ok: 1, ko: 1, nonVerifiable: 1, sansVerdict: 1 },
    archi: 'conforme',
    triches: 2,
    preuve: { mobile: 'ratee' },
    agents: 2,
    coutUsd: 1.8,
  })
  // Les sections d'avant ne changent pas : le bloc vient après « Durée, coût et tokens ».
  expect(md.indexOf('## Durée, coût et tokens')).toBeLessThan(md.indexOf('<!-- revo-flow:bilan'))
})

test('bilanDuRapport : porte absente, rouge, acceptée ou observée ; aveugle selon le verdict de la porte ; léger ; preuve web', () => {
  const b = (over: Partial<RapportInput>) => bilanDuRapport({ ...BASE, ...over })
  // Sans porte ni version : porte absente, pas de champ version ; trois fichiers vus, donc pas aveugle.
  expect(b({})).toMatchObject({ porte: 'absente', porteAveugle: false, archi: 'absente', triches: 0, preuve: {} })
  expect('version' in b({})).toBe(false)
  expect(b({ verif: { ...VERT, etat: 'non-verifie' } }).porte).toBe('rouge')
  expect(b({ verif: { ...VERT, etat: 'non-verifie', accepte: true } }).porte).toBe('acceptee')
  expect(b({ verif: { ...VERT, etat: 'non-verifie' }, porte: { accepte: true } }).porte).toBe('acceptee')
  expect(b({ verif: { ...VERT, etat: 'observe' } }).porte).toBe('absente')
  expect(b({ verif: { ...VERT, etat: 'off' } }).porte).toBe('absente')
  // Aveugle (v3.14) : le verdict de la porte (vue « aveugle », vuePorte) ; un flow sans fichier modifié n'avait rien à vérifier, il n'est pas aveugle.
  const sautees = porteDe(commande('lint', 'lint', 'saute', 'aucun fichier concerné'), commande('test', 'tests', 'saute', 'aucun fichier **/*.dart modifié'), commande('crap', 'qualite', 'ok'))
  expect(b({ verif: { ...VERT, vue: 'aveugle' }, porte: sautees })).toMatchObject({ porte: 'verte', porteAveugle: true })
  expect(b({ entries: [], verif: { ...VERT, vue: 'rien' }, porte: sautees })).toMatchObject({ porte: 'verte', porteAveugle: false })
  expect(b({ entries: [] }).porteAveugle).toBe(false)
  const uneLancee = porteDe(commande('lint', 'lint', 'saute', 'aucun fichier concerné'), commande('test', 'tests', 'ok'))
  expect(b({ verif: VERT, porte: uneLancee }).porteAveugle).toBe(false)
  // Mode léger : sans revue d'architecture, « leger » ; une revue terminée sans verdict (passée) compte absente.
  expect(b({ flow: { ...FLOW, leger: true } }).archi).toBe('leger')
  expect(b({ flow: { ...FLOW, leger: true } }).leger).toBe(true)
  expect(b({ archi: { verdict: 'passee' } }).archi).toBe('absente')
  expect(b({ archi: { verdict: 'non-verifiable' } }).archi).toBe('ko')
  // Preuve web : ok avec une capture, ratée sans ; non demandée, absente.
  const web = (captures: string[], etat = 'arrete') => b({ web: { etat, captures } as WebView }).preuve
  expect(web(['/s/capture-1.png'])).toEqual({ web: 'ok' })
  expect(web([])).toEqual({ web: 'ratee' })
  expect(web([], 'non-demande')).toEqual({})
})

test('rapportMarkdown : un « -- » du projet n’ouvre ni ne ferme le commentaire ; lireRapport relit le bloc tel quel', () => {
  const md = rapportMarkdown({ ...BASE, flow: { ...FLOW, project: 'ui--vel-->' }, version: '3.13.0' })
  const { last } = blocDe(md)
  expect(last.slice(4, -3)).not.toContain('--')
  const lu = lireRapport(md)
  expect(lu?.projet).toBe('ui--vel-->')
  expect(lu?.version).toBe('3.13.0')
  expect(lu?.titre).toBe('Code promo panier')
})
