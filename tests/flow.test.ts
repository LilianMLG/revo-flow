import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import {
  LEAD_BRIEF,
  agentBrief,
  allFinished,
  applyStep,
  bashReadFile,
  findAgent,
  finishTasks,
  reworkTasks,
  reworkTitle,
  flowRecap,
  fmtDuration,
  leadBrief,
  matchAgent,
  parsePlan,
  pauseTasks,
  planMarkdown,
  planQuestion,
  progress,
  remainingTasks,
  historyText,
  isTester,
  verifCost,
  verifMark,
} from '../hooks/lib'
import { bestFeatureLine, measureLine } from '../hooks/ui/views'
import { readSnapshot, resumedFlow, type FlowSnapshot } from '../hooks/reprise'
import type { JournalEntry } from '../hooks/lib'
import type { Flow, FlowAgent } from '../types'
import type { CacheStats } from '../types/cache'
import type { ProjetVerif } from '../types/verif'
import { MACOS, OSES, WINDOWS, diskKey, native, type Os } from './helpers/os'

const rootOf = (os: Os) => native(os, 'Documents', 'Front', 'ui-vel')
const ROOT = rootOf(WINDOWS)
const FILE = `${ROOT}\\components\\Basket.vue`
const NOW = Date.UTC(2026, 9, 12, 9)
const STEP_USAGE = { model: 'x', input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 20 }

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

function world(on: On, os: Os = WINDOWS, store: Record<string, unknown> = {}) {
  // Le store du plugin en mémoire, lisible par le test (instantané de reprise, journal) ; une copie à chaque lecture et écriture.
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
  const runs: string[][] = []
  // Les hash git des fichiers (hash-object) et la sortie de tsc, que les tests de la vérification font varier.
  const hashes: Record<string, string> = {}
  const verifRun = { tsc: { exitCode: 0, stdout: '', stderr: '' } }
  // Un test peut répondre lui-même à certaines commandes (le moteur n'accepte qu'un process.run) : undefined = la suite.
  const runAvant: { repond?: (argv: string[]) => unknown } = {}
  on('process.run', (_$, e) => {
    const avant = runAvant.repond?.([...e.argv])
    if (avant !== undefined) return avant as never
    runs.push([...e.argv])
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv.includes('--unified=3')) {
      gitDiff.calls.push([...e.argv])
      return out(gitDiff.out)
    }
    if (e.argv.includes('ls-files')) return out(Object.entries(tracked).map(([p, h]) => `100644 ${h.padEnd(40, '0')} 0\t${p}\0`).join(''))
    if (e.argv.includes('status') || e.argv.includes('log') || e.argv.includes('diff')) return out('')
    if (e.argv.includes('--short')) return out('abc1234\n')
    // git hash-object (manifestes, tests gelés) : le hash que le test décide, sinon un hash fixe.
    if (e.argv.includes('hash-object')) {
      const paths = ((e as unknown as { init?: { stdin?: string } }).init?.stdin ?? '').split('\n').filter(Boolean)
      const list = paths.length ? paths : [e.argv.at(-1)!]
      return out(`${list.map(p => hashes[p] ?? H0).join('\n')}\n`)
    }
    if (e.argv.includes('rev-parse') && !e.argv.includes('--abbrev-ref')) return out(`${COMMIT}\n`)
    // Les commandes de vérification : la sortie de tsc que le test décide (cmd /c sous Windows compris).
    if (e.argv.includes('tsc')) return { value: { ...verifRun.tsc, isStdoutTruncated: false, isStderrTruncated: false } }
    return out('feat/promo\n')
  })
  // fs.stat : ce que le test met dans `stats` (par clé diskKey), sinon la racine du projet.
  const stats: Record<string, unknown> = {}
  on('fs.stat', (_$, e) => ({ value: stats[diskKey(e.path)] ?? { realPath: rootOf(os), kind: 'directory' } }) as never)
  // Les dossiers listés (fs.list), par clé diskKey : vides sauf ceux que le test remplit (agents installés).
  const lists: Record<string, { name: string; kind: string }[]> = {}
  on('fs.list', (_$, e) => (accessed.push(`list ${diskKey(e.path)}`), { value: lists[diskKey(e.path)] ?? [] }) as never)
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
  // Les chemins que revo-flow lit, teste ou liste : le test « coffre vide » vérifie qu'ils sont les mêmes qu'en 3.8.0.
  const accessed: string[] = []
  on('fs.read', (_$, e) => (accessed.push(`read ${at(e.path)}`), at(e.path) in disk ? { value: disk[at(e.path)]! } : { deny: `ENOENT ${e.path}` }) as never)
  on('fs.write', (_$, e) => {
    disk[at(e.path)] = e.text
    return { value: undefined } as never
  })
  on('fs.exists', (_$, e) => (accessed.push(`exists ${at(e.path)}`), { value: at(e.path) in disk }) as never)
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
  // sansApercu : la surface refuse une question avec aperçus (l'IDE Orca), par un refus ou par une erreur de validation.
  const ctl: { answer: string | undefined; pending: ((a: string) => void) | undefined; sansApercu?: 'refus' | 'erreur' } = { answer: 'Lancer', pending: undefined }
  // Les surfaces de la session : vide = claude -p (personne à qui demander).
  const surfaces: string[] = ['terminal']
  on('session.surfaces', () => ({ value: [...surfaces] }) as never)
  on('tool.call', (_$, e) => {
    if (e.tool === 'AskUserQuestion') {
      asked.push(JSON.stringify(e))
      if (ctl.sansApercu && /"preview"/.test(JSON.stringify(e))) {
        return (ctl.sansApercu === 'refus' ? { deny: REFUS_APERCU } : { result: REFUS_APERCU, isError: true }) as never
      }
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
    store,
    sent,
    opened,
    prompts,
    spawned,
    lists,
    stats,
    status,
    ctl,
    asked,
    notified,
    stopped,
    toasts,
    aborted,
    registered,
    accessed,
    disk,
    states,
    tracked,
    gitDiff,
    haiku,
    runs,
    runAvant,
    hashes,
    verifRun,
    surfaces,
    statuses,
    redraws: () => redraws,
  }
}

const H0 = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const COMMIT = 'c0ffee0000000000000000000000000000000000'

/** Le refus d'une surface qui n'affiche pas les aperçus d'AskUserQuestion (l'IDE Orca), tel que Claude Code l'écrit. */
const REFUS_APERCU =
  "InputValidationError: Only an option's label and description are shown here, not previews. Write what the user needs to compare in your reply or in the descriptions, then ask again with those two fields alone."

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

// ── Sans la commande, le mod ne fait rien ────────────────────────────────

test('sans /revo-flow : aucune consigne ajoutée, aucune barre, aucun panneau', async ($, on) => {
  const w = world(on)
  await $.prompt.submit({ text: 'ajoute un code promo dans le panier avec validation', origin: { kind: 'composer' } } as never)
  expect(w.sent[0]!.context).toEqual([])
  const band = await drawn($, 'terminal', 'AbovePrompt')
  expect(band.text).not.toMatch(/revo-flow|Lire les specs/)
  expect(w.opened).toEqual([])
})

// ── Le flow complet ──────────────────────────────────────────────────────

test('/revo-flow : le panneau attend le plan, puis plan, répartition et exécution avec une barre par agent', async ($, on) => {
  const w = world(on)
  const sentSteps: string[] = []
  on('turn.step', async function* (_$, e) {
    sentSteps.push(`${e.agentId ?? 'main'}:${e.model}:${e.effort}`)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: STEP_USAGE } as never
  })

  // 1. La commande laisse le rôle d'orchestrateur en note cachée, puis envoie la demande telle quelle.
  const started = await launch($, w)
  expect(started.text).toMatch(/Opus 5\.5 lit la demande/)
  expect((started.context ?? []).join('\n')).toMatch(/tu es l'orchestrateur[\s\S]*mcp__revo-flow__plan/)
  expect(w.sent.map(x => x.text)).toEqual(['ajoute un code promo dans le panier avec validation côté API'])

  // Analyse des specs : le panneau dit seulement qu'il attend le plan d'exécution, sans aucun agent.
  await $.turn.start({ turnId: 't' } as never)
  await $.tool.call({ tool: 'Read', file_path: FILE } as never)
  let band = await drawn($, 'terminal', 'AbovePrompt')
  expect(band.text).toMatch(/Lire les specs et planifier 1\/4/)
  expect(w.opened).toEqual(['revo-flow'])
  let pane = await drawn($, 'desktop', 'Pane')
  expect(pane.alts).toMatch(/En attente du plan d’exécution/)
  expect(pane.alts).not.toMatch(/Orchestrateur|Front panier/)
  expect((await drawn($, 'terminal', 'Pane')).text).toMatch(/En attente du plan d’exécution/)

  // Aucun sous-agent avant le plan.
  const early = await spawn($, 'Explorer')
  expect(early.deny).toMatch(/aucun sous-agent avant le plan/)

  // 2. Le plan : un plan invalide est refusé, le bon est enregistré et dit qui lancer.
  const bad = await $.tool.call({ tool: 'mcp__revo-flow__plan', titre: 'x', agents: [{ nom: 'A', modele: 'gpt', effort: 'low', taches: ['t'] }] } as never)
  expect(JSON.stringify(bad)).toMatch(/modele doit être haiku, sonnet ou opus/)
  const ok = await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  expect(JSON.stringify(ok)).toMatch(/« Front panier » \(general-purpose, Sonnet 5\.5\), « API promo »/)
  // Le modèle vient d'écrire le plan : ses tâches ne lui sont pas renvoyées.
  expect(JSON.stringify(ok)).not.toMatch(/tâches/)
  pane = await drawn($, 'desktop', 'Pane')
  expect(pane.alts).toMatch(/Front panier, Sonnet 5\.5, Sonnet · medium, En attente/)

  // 3. Les agents sont lancés : modèle imposé, tâches ajoutées au prompt.
  const front = await spawn($, 'Front panier')
  const api = await spawn($, 'API promo')
  expect(front.model).toBe('claude-sonnet-5-5')
  expect(api.model).toBe('claude-opus-5-5')
  expect(w.prompts[0]).toMatch(/Mission de Front panier[\s\S]*1\. Lire le panier\n2\. Ajouter le champ\n3\. Tester[\s\S]*mcp__revo-flow__step/)

  // L'effort choisi pour chaque sous-agent est appliqué à ses requêtes ; l'orchestrateur garde le sien.
  const step = async (agentId: string | undefined, model: string) => {
    for await (const _ of $.turn.step({ turnId: 't', index: 0, model, effort: 'high', messageCount: 1, ...(agentId ? { agentId } : {}) })) void _
  }
  await step('a-front', 'claude-sonnet-5-5')
  await step('a-api', 'claude-opus-5-5')
  await step(undefined, 'claude-opus-5-5')
  expect(sentSteps).toEqual(['a-front:claude-sonnet-5-5:medium', 'a-api:claude-opus-5-5:high', 'main:claude-opus-5-5:high'])

  // 4. Chaque agent a SA barre : 1/3 pour le front, 1/7 pour l'API, avec le titre de la tâche en cours.
  await $.tool.call({ tool: 'mcp__revo-flow__step', agentId: 'a-api', tache: 1, statut: 'en_cours' } as never)
  await $.tool.call({ tool: 'mcp__revo-flow__step', agentId: 'a-front', tache: 2, statut: 'en_cours' } as never)
  pane = await drawn($, 'desktop', 'Pane')
  expect(pane.alts).toMatch(/Orchestrateur, Opus 5\.5/)
  expect(pane.alts).toMatch(/Session : /)
  expect(pane.alts).toMatch(/Semaine : /)
  expect(pane.alts).not.toMatch(/Aujourd'hui/)
  expect(pane.alts).toMatch(/Front panier, Sonnet 5\.5, Sonnet · medium, Actif/)
  expect(pane.alts).toMatch(/Front panier : tâche 2\/3, Ajouter le champ/)
  expect(pane.alts).toMatch(/API promo, Opus 5\.5, Opus · high, Actif/)
  expect(pane.alts).toMatch(/API promo : tâche 1\/7, Lire le schéma/)
  const term = await drawn($, 'terminal', 'Pane')
  expect(term.text).toMatch(/Front panier[\s\S]*2\/3/)
  expect(term.text).toMatch(/▰▰▱\s+2\/3\s+Ajouter le champ/)
  expect(term.text).toMatch(/● Actif/)
  expect(term.text).toMatch(/Session[\s\S]*Semaine/)
  expect(term.text).not.toMatch(/Aujourd'hui/)

  // 5. Un agent en arrière-plan finit un tour mais tourne encore : il reste Actif.
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'f', reason: 'answer', agentId: 'a-front' } as never)
  pane = await drawn($, 'desktop', 'Pane')
  expect(pane.alts).toMatch(/Front panier, Sonnet 5\.5, Sonnet · medium, Actif/)
  expect(pane.alts).toMatch(/Front panier : tâche 2\/3/)

  // Claude Code le dit fini : il passe Terminé (vu par la vérification périodique), 3/3.
  w.status['a-front'] = 'completed'
  await w.clock.advance(3000)
  await w.clock.settle()
  pane = await drawn($, 'desktop', 'Pane')
  expect(pane.alts).toMatch(/Front panier, Sonnet 5\.5, Sonnet · medium, Terminé/)
  expect(pane.alts).toMatch(/Front panier : tâche 3\/3/)
  // Le terminé descend en bas ; l'actif remonte juste sous l'orchestrateur.
  const order = pane.alts.split('\n').filter(l => /^(Orchestrateur|Front panier|API promo), /.test(l)).map(l => l.split(',')[0])
  expect(order).toEqual(['Orchestrateur', 'API promo', 'Front panier'])
  w.status['a-api'] = 'completed'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'a', reason: 'answer', agentId: 'a-api' } as never)
  band = await drawn($, 'terminal', 'AbovePrompt')
  expect(band.text).toMatch(/Vérifier et conclure 4\/4/)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  band = await drawn($, 'terminal', 'AbovePrompt')
  expect(band.text).toMatch(/100%/)
  expect(await run($, 'statut')).toMatch(/Code promo panier — terminé/)
})

test('un Agent hors plan n’est pas suivi ; un agent interrompu est en échec', async ($, on) => {
  const w = world(on)
  w.ctl.answer = 'Lancer'
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const stray = await spawn($, 'Quelque chose')
  expect(stray.model).toBe('inherit')
  const r = await spawn($, 'Front panier')
  expect(r.model).toBe('claude-sonnet-5-5')
  await $.tool.call({ tool: 'mcp__revo-flow__step', agentId: r.agentId, tache: 1, statut: 'fait' } as never)
  w.status[r.agentId!] = 'killed'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 'q', reason: 'aborted', agentId: r.agentId } as never)
  const pane = await drawn($, 'desktop', 'Pane')
  expect(pane.alts).toMatch(/Front panier, Sonnet 5\.5, Sonnet · medium, Échec/)
  expect(pane.alts).toMatch(/API promo, Opus 5\.5, Opus · high, En attente/)
})

test('/revo-flow stop retire la barre ; /revo-flow sans flow le dit', async ($, on) => {
  const w = world(on)
  expect(await run($, '')).toMatch(/aucun flow en cours/)
  await launch($, w)
  expect(await run($, 'stop')).toMatch(/flow arrêté/)
  const band = await drawn($, 'terminal', 'AbovePrompt')
  expect(band.text).not.toMatch(/Lire les specs/)
})

// ── La logique pure ──────────────────────────────────────────────────────

test('parsePlan : valide les modèles, efforts et tâches', () => {
  const ok = parsePlan(PLAN as never)
  expect('plan' in ok && ok.plan.agents.map(a => `${a.key}:${a.model}:${a.effort}:${a.tasks.length}`)).toEqual([
    'front-panier:sonnet:medium:3',
    'api-promo:opus:high:7',
  ])
  expect(parsePlan({ titre: 'x', agents: [] })).toEqual({ error: '« agents » vide : prévois au moins un sous-agent.' })
  expect(parsePlan({ titre: 'x', agents: [{ nom: 'A', modele: 'haiku', effort: 'max', taches: ['a'] }] })).toEqual({
    error: 'Agent « A » : effort doit être low, medium, high ou xhigh.',
  })
})

test('progress : « n/total » sur la tâche en cours, le titre dessous, et total/total à la fin', () => {
  const tasks = ['A', 'B', 'C'].map(title => ({ title, kind: 'codage' as const, status: 'pending' as const }))
  expect(progress(tasks, 'waiting', false)).toMatchObject({ count: '0/3', label: 'En attente de lancement', percent: 0 })
  expect(progress(tasks, 'running', true)).toMatchObject({ count: '1/3', label: 'A' })
  const two = applyStep(tasks, 2, 'en_cours')!
  expect(two.map(t => t.status)).toEqual(['completed', 'in_progress', 'pending'])
  expect(progress(two, 'running', true)).toMatchObject({ count: '2/3', label: 'B', percent: 50 })
  expect(progress(finishTasks(two, false), 'done', false)).toMatchObject({ count: '3/3', percent: 100 })
  expect(finishTasks(two, true).map(t => t.status)).toEqual(['completed', 'failed', 'pending'])
  expect(applyStep(tasks, 9, 'fait')).toBeUndefined()
})

// ── Validation du plan ───────────────────────────────────────────────────

test('plan validé (« Lancer ») : le dialogue décrit le plan, puis agent.spawn est accepté', async ($, on) => {
  const w = world(on)
  w.ctl.answer = 'Lancer'
  await launch($, w)
  const ok = await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  expect(JSON.stringify(ok)).toMatch(/plan « Code promo panier » enregistré/)
  expect(w.asked.length).toBe(1)
  expect(w.asked[0]!).toMatch(/Front panier — Sonnet 5\.5, effort medium, 3 tâches/)
  const r = await spawn($, 'Front panier')
  expect(r.deny).toBeUndefined()
  expect(r.model).toBe('claude-sonnet-5-5')
})

test('dialogue de validation : le plan en markdown est en aperçu sur « Lancer » et « Annuler »', async ($, on) => {
  const w = world(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const q = (JSON.parse(w.asked[0]!) as { questions: { header: string; options: { label: string; preview?: string }[] }[] }).questions[0]!
  expect(q.header).toBe('revo-flow')
  expect(q.options.map(o => o.label)).toEqual(['Lancer', 'Annuler'])
  for (const o of q.options) {
    expect(o.preview).toMatch(/^# Code promo panier\n/)
    expect(o.preview).toMatch(/## 1\. Front panier\n\nSonnet 5\.5 · effort medium · general-purpose/)
    expect(o.preview).toMatch(/## 2\. API promo/)
    expect(o.preview).toMatch(/2\. Ajouter le champ `codage`/)
  }
})

for (const forme of ['refus', 'erreur'] as const) {
  test(`surface sans aperçu (Orca, ${forme}) : la question est reposée sans aperçu, « Lancer » lance le plan`, async ($, on) => {
    const w = world(on)
    w.ctl.sansApercu = forme
    await launch($, w)
    const r = await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
    expect(JSON.stringify(r)).toMatch(/plan « Code promo panier » enregistré/)
    expect(w.asked.length).toBe(2)
    expect(w.asked[0]!).toMatch(/"preview"/)
    expect(w.asked[1]!).not.toMatch(/"preview"/)
    expect((await spawn($, 'Front panier')).model).toBe('claude-sonnet-5-5')
  })
}

test('surface sans aperçu : « Annuler » sur la question reposée annule toujours le plan', async ($, on) => {
  const w = world(on)
  w.ctl.sansApercu = 'refus'
  w.ctl.answer = 'Annuler'
  await launch($, w)
  const r = await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  expect(JSON.stringify(r)).toMatch(/plan annulé par l’utilisateur/)
  expect(w.asked.length).toBe(2)
})

test('une autre question de revo-flow (stop) n’a pas d’aperçu', async ($, on) => {
  const w = world(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  await spawn($, 'Front panier')
  w.ctl.answer = 'Garder les agents'
  await run($, 'stop')
  expect(w.asked.length).toBe(2)
  expect(w.asked[1]!).not.toMatch(/preview/)
})

for (const os of OSES) {
  test(`plan.md (${os.nom}) : écrit dans ~/.claude/revo-flow/plans, le bouton du panneau l’ouvre`, async ($, on) => {
    const w = world(on, os)
    w.ctl.answer = undefined
    await launch($, w)
    const planned = $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
    await w.clock.settle()
    const md = w.disk['/Users/x/.claude/revo-flow/plans/code-promo-panier.md']
    expect(md).toBeDefined()
    expect(md!).toMatch(/^# Code promo panier\n/)
    expect(md!).toMatch(/\*\*Demande\*\* : ajoute un code promo dans le panier/)
    expect(md!).toMatch(/\*\*Projet\*\* : ui-vel · feat\/promo/)
    for (const surface of ['terminal', 'desktop'] as const) {
      w.runs.length = 0
      const ui = await $.ui.mount({ plugin: 'revo-flow', surface, component: 'Pane', requestId: 'revo-flow', props: { bodyColumns: 100 } as never } as never)
      await ui.press({ key: 'plan-file' })
      await ui.unmount()
      const opener = w.runs.find(r => r[0] === 'open' || r[0] === 'cmd')
      expect(opener).toEqual(
        os === WINDOWS
          ? ['cmd', '/c', 'start', '', 'C:\\Users\\x\\.claude\\revo-flow\\plans\\code-promo-panier.md']
          : ['open', '/Users/x/.claude/revo-flow/plans/code-promo-panier.md'],
      )
    }
    w.ctl.pending!('Lancer')
    await planned
  })
}

test('plan en attente de validation : agent.spawn refusé tant que l’utilisateur n’a pas répondu', async ($, on) => {
  const w = world(on)
  w.ctl.answer = undefined
  await launch($, w)
  const planned = $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  await w.clock.settle()
  expect(w.ctl.pending).toBeDefined()
  const early = await spawn($, 'Front panier')
  expect(early.deny).toMatch(/attend la validation/)
  w.ctl.pending!('Lancer')
  await planned
  const r = await spawn($, 'Front panier')
  expect(r.deny).toBeUndefined()
  expect(r.model).toBe('claude-sonnet-5-5')
})

test('plan annulé : retour à la planification, aucun agent avant un nouveau plan', async ($, on) => {
  const w = world(on)
  w.ctl.answer = 'Annuler'
  await launch($, w)
  const res = await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  expect(JSON.stringify(res)).toMatch(/plan annulé par l’utilisateur/)
  const r = await spawn($, 'Front panier')
  expect(r.deny).toMatch(/aucun sous-agent avant le plan/)
})

test('validerPlan désactivé : le plan part sans dialogue', { options: { validerPlan: false } }, async ($, on) => {
  const w = world(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  expect(w.asked.length).toBe(0)
  expect((await spawn($, 'API promo')).model).toBe('claude-opus-5-5')
}, )

// ── Dernier tour, conflits, arrêt, notifications ────────────────────────

test('lastTurn : alimenté par turn.step puis figé par turn.complete, affiché sur la ligne de fin de tour', async ($, on) => {
  const w = world(on)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: STEP_USAGE } as never
  })
  await launch($, w)
  await $.turn.start({ turnId: 't' } as never)
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', effort: 'high', messageCount: 1 })) void _
  let band = await drawn($, 'terminal', 'AbovePrompt')
  expect(band.text).toMatch(/Prompt en cours/)
  await $.turn.complete({
    answer: '',
    durationMs: 192000,
    isAborted: false,
    turnId: 't',
    reason: 'answer',
    usage: { model: 'claude-opus-5-5', input_tokens: 300, output_tokens: 80, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 },
  } as never)
  band = await drawn($, 'terminal', 'AbovePrompt')
  expect(band.text).toMatch(/Dernier prompt/)
  expect(band.text).toMatch(/300 ↑/)
  const ui = await $.ui.mount({
    plugin: 'revo-flow',
    surface: 'terminal',
    component: 'TurnDuration',
    props: { word: 'Baked', durationMs: 192000 } as never,
  } as never)
  const text = (await ui.findAll({ text: /./ })).map(x => x.text).join('\n')
  await ui.unmount()
  expect(text).toMatch(/⏱ 3 m 12/)
  expect(text).toMatch(/300 in/)
  expect(text).toMatch(/80 out/)
})

async function twoRunning($: Engine, w: ReturnType<typeof world>) {
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = await spawn($, 'Front panier')
  const api = await spawn($, 'API promo')
  return { front: front.agentId!, api: api.agentId! }
}

test('conflit de fichiers, mode avertir : un toast prévient et la modification passe', async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  const first = await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  expect(first.deny).toBeUndefined()
  const second = await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: api, tool_use_id: 'u2' } as never)
  expect(second.deny).toBeUndefined()
  expect(w.toasts.join('\n')).toMatch(/aussi modifié par « Front panier »/)
})

test('conflit de fichiers, mode refuser : la modification du second agent est refusée', { options: { conflits: 'refuser' } }, async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  const second = await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: api, tool_use_id: 'u2' } as never)
  expect(second.deny).toMatch(/en cours de modification par l’agent « Front panier »/)
  expect(w.toasts.length).toBe(0)
})

test('/revo-flow stop : TaskStop sur chaque agent en cours, tour de l’orchestrateur interrompu', async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  w.ctl.answer = 'Tout arrêter'
  await $.turn.start({ turnId: 'lead-1' } as never)
  const text = await run($, 'stop')
  expect(w.stopped.sort()).toEqual([api, front].sort())
  expect(w.aborted).toEqual(['lead-1'])
  expect(text).toMatch(/agents et orchestrateur interrompus/)
  expect(await run($, '')).toMatch(/aucun flow en cours/)
})

test('/revo-flow stop : « Garder les agents » ne touche à aucun agent', async ($, on) => {
  const w = world(on)
  await twoRunning($, w)
  w.ctl.answer = 'Garder les agents'
  const text = await run($, 'stop')
  expect(w.stopped).toEqual([])
  expect(w.aborted).toEqual([])
  expect(text).toMatch(/continuent jusqu’au bout/)
})

test('notification quand un agent échoue', async ($, on) => {
  const w = world(on)
  const { front } = await twoRunning($, w)
  w.status[front] = 'killed'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 'q', reason: 'aborted', agentId: front } as never)
  expect(w.notified.join('\n')).toMatch(/agent « Front panier » en échec/)
})

test('notifier désactivé : aucune notification', { options: { notifier: false } }, async ($, on) => {
  const w = world(on)
  const { front } = await twoRunning($, w)
  w.status[front] = 'killed'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 'q', reason: 'aborted', agentId: front } as never)
  expect(w.notified).toEqual([])
})

// ── Attente d'un autre agent ─────────────────────────────────────────────

const STEP = 'mcp__revo-flow__step'
const agentIn = (w: ReturnType<typeof world>, key: string) => (w.states.flow as Flow).agents.find(a => a.key === key)!
const endTurn = async ($: Engine, w: ReturnType<typeof world>, agentId: string, status: string) => {
  w.status[agentId] = status
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: status !== 'completed', turnId: 'x', reason: 'answer', agentId } as never)
  await w.clock.settle()
}

test('attente : l’agent qui attend un autre n’est pas en échec, puis il est relancé quand l’autre a fini', async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  await $.tool.call({ tool: STEP, agentId: front, tache: 1, statut: 'fait' } as never)
  const r = await $.tool.call({ tool: STEP, agentId: front, tache: 2, statut: 'attente', attend: '« api promo »' } as never)
  expect(JSON.stringify(r)).toMatch(/tâche 2\/3 en attente de « API promo » : termine ta réponse/)
  await endTurn($, w, front, 'completed')

  // (a) Carte « Attend « API promo » », ni échec ni notification ; la tâche suspendue repart en pending.
  const pane = await drawn($, 'desktop', 'Pane')
  expect(pane.alts).toMatch(/Front panier, Sonnet 5\.5, Sonnet · medium, Attend « API promo »/)
  expect(pane.alts).not.toMatch(/Front panier, .*Échec/)
  expect(w.notified.join('\n')).not.toMatch(/en échec/)
  expect(w.toasts.join('\n')).toMatch(/« Front panier » attend « API promo »/)
  let fp = agentIn(w, 'front-panier')
  expect(fp.status).toBe('blocked')
  expect(fp.agentId).toBeUndefined()
  expect(fp.waitingFor).toMatchObject({ key: 'api-promo', name: 'API promo' })
  expect(fp.tasks.map(t => t.status)).toEqual(['completed', 'pending', 'pending'])
  expect(w.sent.map(x => x.text).join('\n')).not.toMatch(/relance l’agent « Front panier »/)
  const term = await drawn($, 'terminal', 'Pane')
  expect(term.text).toMatch(/○ Attend « API promo »/)
  expect(term.text).toMatch(/Relancer/)
  expect(term.text).toMatch(/1 en attente/)

  // (b) « API promo » finit : « Front panier » est réarmé (waiting, 2e tentative) et l'orchestrateur doit le relancer.
  await endTurn($, w, api, 'completed')
  expect(w.sent.map(x => x.text).join('\n')).toMatch(
    /revo-flow : « API promo » a fini, « Front panier » l’attendait : reprends l’agent « Front panier » avec SendMessage \(to: "a-front"\) .*ou relance-le avec l’outil Agent .*: Ajouter le champ ; Tester/,
  )
  fp = agentIn(w, 'front-panier')
  expect(fp.status).toBe('waiting')
  expect(fp.attempts).toBe(2)
  expect(fp.waitingFor).toBeUndefined()
  // L'orchestrateur le relance : il retravaille, toujours 2e tentative.
  const again = await spawn($, 'Front panier')
  expect(again.model).toBe('claude-sonnet-5-5')
  fp = agentIn(w, 'front-panier')
  expect(fp.status).toBe('running')
  expect(fp.attempts).toBe(2)
})

test('attente : « Quelqu’un » hors plan, l’agent reste en attente et l’orchestrateur est prévenu', async ($, on) => {
  const w = world(on)
  const { front } = await twoRunning($, w)
  const r = await $.tool.call({ tool: STEP, agentId: front, tache: 1, statut: 'attente', attend: 'Quelqu’un' } as never)
  expect(JSON.stringify(r)).toMatch(/pas un agent du plan/)
  await endTurn($, w, front, 'completed')
  expect(w.sent.map(x => x.text).join('\n')).toMatch(/revo-flow : l’agent « Front panier » attend « Quelqu’un » \(hors plan\) ; reste : Lire le panier ; Ajouter le champ ; Tester/)
  expect(agentIn(w, 'front-panier').status).toBe('blocked')
  expect(w.notified.join('\n')).not.toMatch(/en échec/)
})

test('attente : l’agent attendu échoue, l’orchestrateur est prévenu ; un agent interrompu reste en échec', async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  await $.tool.call({ tool: STEP, agentId: front, tache: 2, statut: 'attente', attend: 'API promo' } as never)
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'killed')
  expect(w.sent.map(x => x.text).join('\n')).toMatch(/l’agent « Front panier » attend « API promo » \(en échec\).*Relance « API promo » puis « Front panier »/)
  expect(agentIn(w, 'front-panier').status).toBe('blocked')
  expect(agentIn(w, 'api-promo').status).toBe('failed')
  // Les deux ont fini (l'un en échec, l'autre en attente) : la fin du tour de l'orchestrateur clôt le flow.
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/terminé .*1 agent en attente/)

})

test('attente : un agent tué après avoir signalé une attente reste en échec', async ($, on) => {
  const w = world(on)
  const { front } = await twoRunning($, w)
  await $.tool.call({ tool: STEP, agentId: front, tache: 1, statut: 'attente', attend: 'API promo' } as never)
  await endTurn($, w, front, 'killed')
  expect(agentIn(w, 'front-panier').status).toBe('failed')
  expect(w.notified.join('\n')).toMatch(/agent « Front panier » en échec/)
})

test('agent tenu « waiting » par son travail de fond après son tour : fini, puis rouvert s’il se réveille', async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  await endTurn($, w, front, 'waiting')
  expect(agentIn(w, 'front-panier').status).toBe('done')
  // Encore dans son tour (waiting sur un Agent imbriqué) : toujours au travail.
  w.status[api] = 'waiting'
  await w.clock.advance(3000)
  await w.clock.settle()
  expect(agentIn(w, 'api-promo').status).toBe('running')
  // Son travail de fond le réveille : il reprend.
  await $.turn.start({ turnId: 'r', agentId: front } as never)
  expect(agentIn(w, 'front-panier').status).toBe('running')
  await endTurn($, w, front, 'idle')
  await endTurn($, w, api, 'completed')
  expect((w.states.flow as Flow).agents.map(a => a.status)).toEqual(['done', 'done'])
  expect((w.states.flow as Flow).phase).toBe('review')
})

test('plan : Échap sur le dialogue l’annule ; sous -p il part', async ($, on) => {
  const w = world(on)
  w.ctl.answer = DISMISS
  await launch($, w)
  const r = await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  expect(JSON.stringify(r)).toMatch(/plan annulé par l’utilisateur/)
  expect((w.states.flow as Flow).phase).toBe('planning')
  w.surfaces.length = 0
  const ok = await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  expect(JSON.stringify(ok)).toMatch(/plan « Code promo panier » enregistré/)
})

test('/revo-flow stop : Échap ne change rien', async ($, on) => {
  const w = world(on)
  await twoRunning($, w)
  w.ctl.answer = DISMISS
  expect(await run($, 'stop')).toMatch(/stop annulé/)
  expect(w.stopped).toEqual([])
  expect((w.states.flow as Flow).agents.every(a => a.status === 'running')).toBe(true)
})

test('panneau, Tout arrêter : confirmé d’abord, puis personne n’est relancé et le flow finit « arrêté », sans fiche', async ($, on) => {
  const w = world(on)
  const { front } = await twoRunning($, w)
  await $.tool.call({ tool: STEP, agentId: front, tache: 2, statut: 'attente', attend: 'API promo' } as never)
  await endTurn($, w, front, 'completed')
  await $.turn.start({ turnId: 'lead-2' } as never)
  const press = async () => {
    const ui = await $.ui.mount({ plugin: 'revo-flow', surface: 'terminal', component: 'Pane', requestId: 'revo-flow', props: { bodyColumns: 100 } as never } as never)
    await ui.press({ key: 'stop-all' })
    await ui.unmount()
    await w.clock.settle()
  }
  w.ctl.answer = 'Continuer'
  await press()
  expect(w.stopped).toEqual([])
  expect(w.asked.join('\n')).toMatch(/Arrêter 1 agent et l’orchestrateur \?/)
  w.ctl.answer = 'Arrêter'
  await press()
  expect(w.stopped).toEqual(['a-api'])
  expect(w.aborted).toEqual(['lead-2'])
  expect(w.sent.map(x => x.text).join('\n')).not.toMatch(/relance|Relance/)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 'lead-2', reason: 'aborted' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/« Code promo panier » arrêté/)
  expect(w.notified.join('\n')).not.toMatch(/terminé/)
})

test('nouveau /revo-flow pendant un flow : remplacé seulement avec accord', async ($, on) => {
  const w = world(on)
  await twoRunning($, w)
  w.ctl.answer = 'Garder le flow en cours'
  const kept = await $.command.run({ command: 'revo-flow', args: 'autre chose à faire' } as never)
  expect(kept.text).toMatch(/demande non lancée, « Code promo panier » continue/)
  expect((w.states.flow as Flow).title).toBe('Code promo panier')
  w.ctl.answer = 'Remplacer'
  await $.command.run({ command: 'revo-flow', args: 'autre chose à faire' } as never)
  expect(w.stopped.sort()).toEqual(['a-api', 'a-front'])
  expect((w.states.flow as Flow).phase).toBe('planning')
  expect((w.states.flow as Flow).request).toBe('autre chose à faire')
})

test('relance par SendMessage : l’agent en attente repris sous son id est suivi de nouveau, sans nouvel Agent', async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  await $.tool.call({ tool: STEP, agentId: front, tache: 2, statut: 'attente', attend: 'API promo' } as never)
  await endTurn($, w, front, 'completed')
  expect(agentIn(w, 'front-panier').lastAgentId).toBe(front)
  await endTurn($, w, api, 'completed')
  expect(agentIn(w, 'front-panier').status).toBe('waiting')
  // L'orchestrateur suit la consigne : SendMessage réveille l'agent sous le même id.
  w.status[front] = 'running'
  await $.turn.start({ turnId: 'sm', agentId: front } as never)
  const fp = agentIn(w, 'front-panier')
  expect(fp.status).toBe('running')
  expect(fp.agentId).toBe(front)
  expect(fp.attempts).toBe(2)
  expect(fp.tasks.map(t => t.status)).toEqual(['completed', 'pending', 'pending'])
  expect((w.states.flow as Flow).phase).toBe('running')
  await endTurn($, w, front, 'completed')
  expect(agentIn(w, 'front-panier').status).toBe('done')
})

test('éclaireur : un Explore avant le plan part après accord, compté pour l’orchestrateur ; refusé sinon', async ($, on) => {
  const w = world(on)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: STEP_USAGE } as never
  })
  await launch($, w)
  const general = await spawn($, 'Lire tout le code')
  expect(general.deny).toMatch(/aucun sous-agent avant le plan, sauf un éclaireur Explore/)
  const explore = (description: string) =>
    $.agent.spawn({ prompt: 'Cartographie', description, subagentType: 'Explore', model: 'haiku', provider: { kind: 'model' } } as never)
  w.ctl.answer = 'Refuser'
  expect((await explore('Carte du panier')).deny).toMatch(/éclaireur refusé par l’utilisateur/)
  w.ctl.answer = 'Autoriser'
  const ok = await explore('Carte du panier')
  expect(ok.deny).toBeUndefined()
  expect(w.asked.join('\n')).toMatch(/un éclaireur en lecture seule avant le plan : « Carte du panier »/)
  expect((w.states.flow as Flow).agents).toEqual([])
  // Ses tokens vont à l'orchestrateur, sans changer le modèle affiché de celui-ci.
  for await (const _ of $.turn.step({ turnId: 's', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: ok.agentId! })) void _
  const lead = w.states.lead as { costUsd: number; modelId: string }
  expect(lead.costUsd).toBeGreaterThan(0)
  expect(lead.modelId).toBe('claude-opus-5-5')
})

test('historique : chaque flow fini entre au journal, /revo-flow historique le résume par modèle', async ($, on) => {
  const w = world(on)
  expect(await run($, 'historique')).toMatch(/aucun flow dans l’historique/)
  const { front, api } = await twoRunning($, w)
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'killed')
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  const h = await run($, 'historique')
  expect(h).toMatch(/revo-flow · historique : 1 flow/)
  expect(h).toMatch(/Code promo panier \(ui-vel\) · .* · 2 agents · 1 en échec/)
  expect(h).toMatch(/Sonnet 5\.5 : 1 agent, .* 0 % d’échecs/)
  expect(h).toMatch(/Opus 5\.5 : 1 agent, .* 100 % d’échecs/)
})

test('suivi : redessin tant qu’un agent tourne, inactif signalé une fois après 3 min, ligne d’état du flow', async ($, on) => {
  const w = world(on)
  const { front } = await twoRunning($, w)
  await $.tool.call({ tool: STEP, agentId: front, tache: 1, statut: 'en_cours' } as never)
  const before = w.redraws()
  await w.clock.advance(3000)
  await w.clock.settle()
  expect(w.redraws()).toBeGreaterThan(before)
  expect(w.statuses.at(-1)).toMatch(/^revo-flow · Code promo panier · \d+ % · 2 actifs · /)
  await w.clock.advance(181_000)
  await w.clock.settle()
  await w.clock.advance(3000)
  await w.clock.settle()
  expect(w.toasts.filter(t => /« Front panier » inactif depuis/.test(t))).toHaveLength(1)
  expect(w.notified.join('\n')).toMatch(/« Front panier » inactif depuis .* bloqué \?/)
})

test('attente en boucle à trois agents : l’orchestrateur est prévenu', async ($, on) => {
  const w = world(on)
  await launch($, w)
  const three = { ...PLAN, agents: [...PLAN.agents, { nom: 'Tests', modele: 'haiku', effort: 'low', taches: ['Écrire les tests'] }] }
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...three } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  const tests = (await spawn($, 'Tests')).agentId!
  await $.tool.call({ tool: STEP, agentId: front, tache: 1, statut: 'attente', attend: 'API promo' } as never)
  await endTurn($, w, front, 'completed')
  await $.tool.call({ tool: STEP, agentId: api, tache: 1, statut: 'attente', attend: 'Tests' } as never)
  await endTurn($, w, api, 'completed')
  expect(w.sent.map(x => x.text).join('\n')).not.toMatch(/en boucle/)
  await $.tool.call({ tool: STEP, agentId: tests, tache: 1, statut: 'attente', attend: 'Front panier' } as never)
  await endTurn($, w, tests, 'completed')
  expect(w.sent.map(x => x.text).join('\n')).toMatch(/l’agent « Tests » attend « Front panier » \(attente croisée\).*en boucle/)
})

test('attente : l’agent attendu a déjà fini, step répond de continuer sans attente', async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  await endTurn($, w, api, 'completed')
  const r = await $.tool.call({ tool: STEP, agentId: front, tache: 2, statut: 'attente', attend: 'API promo' } as never)
  expect(JSON.stringify(r)).toMatch(/« API promo » a déjà fini : continue/)
  expect(agentIn(w, 'front-panier').waitingFor).toBeUndefined()
  expect(agentIn(w, 'front-panier').status).toBe('running')
})

test('conflit de fichiers, mode refuser : le refus propose l’attente', { options: { conflits: 'refuser' } }, async ($, on) => {
  const w = world(on)
  const { front, api } = await twoRunning($, w)
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  const second = await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: api, tool_use_id: 'u2' } as never)
  expect(second.deny).toMatch(/statut attente, attend = « Front panier »/)
})

// ── Cache projet ─────────────────────────────────────────────────────────

const flowCacheOf = (w: ReturnType<typeof world>) => w.states.flowCache as { lus: unknown[] } | null | undefined

/** Un appel de l'outil cache par l'orchestrateur (ou hors flow) : sa réponse en texte. */
const cacheCall = async ($: Engine, args: Record<string, unknown>) => JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__cache', ...args } as never))

type SavedFeature = {
  resume: string
  alias: string[]
  flux: string[]
  entrees: string[]
  deps: string[]
  fichiers: { p: string; role: string; h: string }[]
  pieges: { txt: string; p?: string }[]
  perime: unknown[]
}
/** Le graphe enregistré sur le disque en mémoire (le fichier .json, pas sa copie .tmp). */
const savedGraph = (w: ReturnType<typeof world>) =>
  JSON.parse(Object.entries(w.disk).find(([k, t]) => k.endsWith('.json') && t.includes('"features"'))![1]) as { features: Record<string, SavedFeature> }

test('session.start : aucun outil déclaré sans /revo-flow ; le premier flow déclare plan, step et cache', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  expect(w.registered).toEqual([])
  await launch($, w)
  expect(w.registered).toEqual(expect.arrayContaining(['plan', 'step', 'cache']))
})

test('cache désactivé : ni outil, ni brief, ni consigne sur le cache', { options: { cache: false } }, async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  expect(w.registered).not.toContain('cache')
  const r = await launch($, w)
  expect(r.context?.length).toBe(1)
  expect((r.context ?? []).join('\n')).not.toMatch(/mcp__revo-flow__cache|Cache revo-flow/)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  await spawn($, 'Front panier')
  expect(w.prompts[0]).not.toMatch(/mcp__revo-flow__cache/)
})

/** Ce qu'un flow lancé montre au dehors : outils, contexte envoyé, toasts, accès disque (le 1er outil/le 1er toast compris). */
async function traceFlow($: Engine, w: ReturnType<typeof world>) {
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  const r = await launch($, w)
  return { registered: [...w.registered], context: r.context ?? [], toasts: [...w.toasts], accessed: [...w.accessed] }
}
/** La trace du flow en 3.8.0 (option coffre absente) : les deux tests suivants la comparent à la leur. */
let traceSansCoffre: Awaited<ReturnType<typeof traceFlow>> | undefined

for (const [nom, options] of [['option absente', {}], ['coffre ""', { coffre: '' }], ['coffre « ;  »', { coffre: '  ;  ' }]] as const) {
  test(`coffre vide : revo-flow se comporte comme en 3.8.0 (${nom})`, { options }, async ($, on) => {
    const t = await traceFlow($, world(on))
    expect(t.registered).not.toContain('coffre')
    expect([...t.registered, ...t.toasts, ...t.context].join('\n')).not.toMatch(/coffre|Obsidian/i)
    expect(t.accessed.join('\n')).not.toMatch(/coffre|Obsidian/i)
    expect(t.toasts).toEqual([])
    if (nom === 'option absente') traceSansCoffre = t
    // Joués dans l'ordre, les deux suivants comparent toute leur trace à celle de l'option absente ; lancés seuls, les assertions ci-dessus suffisent.
    if (traceSansCoffre) expect(t).toEqual(traceSansCoffre)
  })
}

// ── Coffre Obsidian (v3.9) : brief, extrait par agent, outil ─────────────

const VAULT = native(WINDOWS, 'Obsidian', 'Cerveau')
const COFFRE = 'mcp__revo-flow__coffre'
const NOTES_COFFRE: Record<string, string> = {
  'Panier.md': '---\ndescription: Le panier et ses codes promo.\n---\nLe panier valide les codes promo côté API.',
  'Cuisine.md': 'Une tarte aux pommes.',
}

/** Le monde de test, avec un coffre sur le disque en mémoire et un papercut connu du projet (signalé hors flow). */
async function mondeCoffre($: Engine, on: On) {
  const w = world(on)
  w.stats[diskKey(VAULT)] = { kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
  w.lists[diskKey(VAULT)] = Object.entries(NOTES_COFFRE).map(([name, t]) => ({ name, kind: 'file', size: t.length, mtimeMs: 1, isLink: false }))
  for (const [nom, t] of Object.entries(NOTES_COFFRE)) w.disk[diskKey(`${VAULT}\\${nom}`)] = t
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__revo-flow__papercut', quoi: 'Lancer le lint', obtenu: 'Option inconnue' } as never)
  return w
}

/** Ce que voit le modèle d'un flow lancé : le context de /revo-flow et le prompt du premier agent. */
async function vuDuModele($: Engine, w: ReturnType<typeof world>) {
  const r = await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  await spawn($, 'Front panier')
  return { context: [...(r.context ?? [])], prompt: w.prompts[0]! }
}

const estBlocCoffre = (s: string) => /^# Coffre « /.test(s)
/** Le flow vu avec un coffre : le test suivant compare le sien, sans coffre, à ceci moins le bloc et l'extrait du coffre. */
let vuAvecCoffre: { context: string[]; prompt: string } | undefined

test('coffre : bloc « Coffre » juste avant les papercuts, outil coffre enregistré, extrait dans le prompt de l’agent après celui du cache', { options: { coffre: VAULT } }, async ($, on) => {
  const w = await mondeCoffre($, on)
  // Hors flow, l'outil répond déjà.
  expect(JSON.stringify(await $.tool.call({ tool: COFFRE, action: 'lire', note: 'Panier' } as never))).toMatch(/partie 1 sur 1/)
  const vu = await vuDuModele($, w)
  expect(w.registered).toContain('coffre')
  const i = vu.context.findIndex(estBlocCoffre)
  const p = vu.context.findIndex(s => /Papercuts connus du projet/.test(s))
  expect(i).toBeGreaterThan(0)
  expect(p).toBe(i + 1)
  expect(vu.context[i]).toMatch(/^- Panier \(Panier\.md\)/m)
  expect(vu.context[i]).not.toMatch(/Cuisine/)
  expect(vu.context[i]).toMatch(/action noter/)
  expect(vu.prompt).toMatch(/# Coffre « Cerveau » : notes liées à ta mission[\s\S]*- Panier \(Panier\.md\)/)
  expect(vu.prompt.indexOf('# Coffre « Cerveau »')).toBeLessThan(vu.prompt.indexOf('Papercuts connus du projet'))
  expect(JSON.stringify(await $.tool.call({ tool: COFFRE, action: 'chercher', requete: 'tarte' } as never))).toMatch(/Cuisine/)
  vuAvecCoffre = vu
})

test('coffre vide : le context de /revo-flow et le prompt des agents sont strictement ceux de la 3.8.0, sans outil coffre', async ($, on) => {
  const w = await mondeCoffre($, on)
  const vu = await vuDuModele($, w)
  expect(w.registered).not.toContain('coffre')
  expect(vu.context.some(estBlocCoffre)).toBe(false)
  expect(vu.prompt).not.toMatch(/Coffre|Obsidian|mcp__revo-flow__coffre/)
  expect(w.accessed.join('\n')).not.toMatch(/Obsidian/)
  // Joué après le précédent : même tableau, dans le même ordre, une fois retirés le bloc et l'extrait du coffre.
  if (vuAvecCoffre) {
    expect(vu.context).toEqual(vuAvecCoffre.context.filter(s => !estBlocCoffre(s)))
    expect(vu.prompt).toBe(vuAvecCoffre.prompt.replace(/\n\n# Coffre « Cerveau » : notes liées à ta mission[\s\S]*?action lire \(note : nom ou chemin\)\./, ''))
  }
})

test('/revo-flow cache clear sans graphe : réponse propre, rien supprimé', async ($, on) => {
  const w = world(on)
  expect(await run($, 'cache clear')).toMatch(/aucun graphe pour ui-vel, rien à supprimer/)
  expect(w.asked).toEqual([])
  expect(w.sent).toEqual([])
})

test('« cache le bouton panier en ES » est une demande ordinaire, pas la sous-commande', async ($, on) => {
  const w = world(on)
  const text = await run($, 'cache le bouton panier en ES')
  await w.clock.advance(1)
  expect(text).toMatch(/lit la demande/)
  expect(w.sent.map(x => x.text)).toEqual(['cache le bouton panier en ES'])
})

test('l’agent de construction revo-flow-cache passe en planification, sans entrer dans le flow', async ($, on) => {
  const w = world(on)
  await launch($, w)
  const builder = await spawn($, 'revo-flow-cache panier')
  expect(builder.deny).toBeUndefined()
  expect((await spawn($, 'Explorer')).deny).toMatch(/aucun sous-agent avant le plan/)
  expect((w.states.flow as Flow).agents).toEqual([])
})

for (const os of [WINDOWS, MACOS]) {
  describe(os.nom, () => {
    test('un Read d’un agent du flow alimente flowCache.lus (chemin relatif, tokens, qui)', async ($, on) => {
      const w = world(on, os)
      const { front } = await twoRunning($, w)
      await $.tool.call({ tool: 'Read', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'), limit: 40, agentId: front, tool_use_id: 'r1' } as never)
      // Hors flow (un agent inconnu) : rien n'est compté.
      await $.tool.call({ tool: 'Read', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'), agentId: 'inconnu', tool_use_id: 'r2' } as never)
      await w.clock.settle()
      // Un Read partiel : 9 tokens par ligne.
      expect(flowCacheOf(w)?.lus).toEqual([{ p: 'components/Basket.vue', tok: 360, par: 'front-panier' }])
    })

    test('mesure : Grep et Glob comptent dans outils, une lecture Bash d’un fichier dans lus, toute autre commande Bash est ignorée', async ($, on) => {
      const w = world(on, os)
      const { front } = await twoRunning($, w)
      await $.tool.call({ tool: 'Grep', pattern: 'promo', agentId: front, tool_use_id: 'g1', sortie: 'x'.repeat(400) } as never)
      await $.tool.call({ tool: 'Glob', pattern: '**/*.vue', agentId: front, tool_use_id: 'g2', sortie: 'y'.repeat(80) } as never)
      await $.tool.call({ tool: 'Bash', command: 'sed -n 1,20p components/Promo.vue', agentId: front, tool_use_id: 'b1', sortie: 'z'.repeat(200) } as never)
      await $.tool.call({ tool: 'Bash', command: 'cat components/Basket.vue | grep promo', agentId: front, tool_use_id: 'b2', sortie: 'w'.repeat(200) } as never)
      await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: front, tool_use_id: 'b3', sortie: 'v'.repeat(4000) } as never)
      await w.clock.settle()
      const fc = w.states.flowCache as { cache: boolean; lus: unknown[]; outils?: number }
      expect(fc.cache).toBe(true)
      expect(fc.outils).toBe(120)
      expect(fc.lus).toEqual([{ p: 'components/Promo.vue', tok: 50, par: 'front-panier', via: 'bash' }])
    })

    test('outil cache : une erreur revient en texte, jamais en exception', async ($, on) => {
      const w = world(on, os)
      await launch($, w)
      const r = await $.tool.call({ tool: 'mcp__revo-flow__cache', action: 'nimporte' } as never)
      expect(JSON.stringify(r)).toMatch(/revo-flow cache : /)
      expect(r.deny).toBeUndefined()
    })

    /** Un projet ui-vel suivi par git : le panier et sa promo, lisibles sur le disque en mémoire. */
    function seedProject(w: ReturnType<typeof world>, os: Os) {
      const root = diskKey(rootOf(os))
      w.tracked['components/Basket.vue'] = 'a1a1a1a1a1a1'
      w.tracked['components/Promo.vue'] = 'b2b2b2b2b2b2'
      w.disk[`${root}/components/Basket.vue`] = `<template><Promo /></template>\n<script setup>\nimport Promo from './Promo.vue'\n</script>\n${'// panier\n'.repeat(40)}`
      w.disk[`${root}/components/Promo.vue`] = `<template><input /></template>\n${'// code promo\n'.repeat(20)}`
    }

    test('/revo-flow cache : construit le graphe, ouvre la section du panneau, texte au terminal', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      const text = await run($, 'cache')
      expect(text).toMatch(/revo-flow cache · ui-vel : 2 fichiers, 0 fiche/)
      expect(w.opened).toEqual(['revo-flow'])
      expect(w.states.cacheOpen).toBe(true)
      expect(w.states.cacheStats).toMatchObject({ projet: 'ui-vel', fichiers: 2 })
      expect(w.sent).toEqual([])
    })

    test('flow avec cache : fiche apprise, proposée au lancement, servie, puis complétée en fin de flow', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      // Une fiche apprise hors flow (manuel).
      const learned = await $.tool.call({
        tool: 'mcp__revo-flow__cache',
        action: 'apprendre',
        feature: 'panier',
        titre: 'Panier et code promo',
        alias: ['panier', 'code promo', 'basket'],
        resume: 'Le panier et son code promo : saisie, validation côté API, application.',
        fichiers: [{ p: 'components/Basket.vue', role: 'coeur' }, { p: 'components/Inconnu.vue', role: 'ui' }],
      } as never)
      expect(JSON.stringify(learned)).toMatch(/fiche « Panier et code promo » apprise \(1 fichier\)/)
      expect(JSON.stringify(learned)).toMatch(/Chemins rejetés, inconnus du projet : components\/Inconnu\.vue/)

      // Au lancement : confirmation, puis la fiche part dans le contexte avec le rôle d'orchestrateur.
      w.ctl.answer = 'Utiliser'
      const started = await launch($, w)
      expect(w.asked[0]).toMatch(/Je pense qu’il s’agit de « Panier et code promo » .confiance 0,[0-9]+. : utiliser la fiche du cache ./)
      expect(started.context?.length).toBe(2)
      expect(started.context?.[1]).toMatch(/Panier/)
      const fc = w.states.flowCache as { servis: { p: string; par: string }[]; feature?: string; injecte: number }
      expect(fc.feature).toBe('panier')
      expect(fc.servis.map(h => `${h.p}:${h.par}`)).toEqual(['components/Basket.vue:brief'])
      expect(fc.injecte).toBeGreaterThan(0)

      // Le flow tourne ; un agent lit un fichier hors fiche ; tout le monde finit sans « apprendre ».
      w.ctl.answer = 'Lancer'
      await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
      const front = (await spawn($, 'Front panier')).agentId!
      const api = (await spawn($, 'API promo')).agentId!
      await $.tool.call({ tool: 'Read', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Promo.vue'), limit: 10, agentId: front, tool_use_id: 'r1' } as never)
      await w.clock.settle()
      w.status[front] = 'completed'
      w.status[api] = 'completed'
      await w.clock.advance(3000)
      await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
      expect(w.notified.join('\n')).toMatch(/« Code promo panier » terminé .* fiche auto « panier » \(rattachée\)/)
      const saved = Object.values(w.disk).find(t => t.includes('"panier"') && t.includes('"features"'))!
      const graph = JSON.parse(saved) as {
        features: Record<string, { fichiers: { p: string; role: string }[]; usages: { servie: number } }>
        journal?: { cache: boolean; feature?: string; appris?: string[]; lus: number }[]
      }
      expect(graph.features.panier!.fichiers.map(f => `${f.p}:${f.role}`)).toEqual(['components/Basket.vue:coeur', 'components/Promo.vue:peripherique'])
      expect(graph.features.panier!.usages.servie).toBe(1)
      // La mesure : une entrée au journal du graphe (cache actif, fiche servie, fiche apprise), plus de baseline à part.
      expect(graph.journal).toEqual([expect.objectContaining({ cache: true, feature: 'panier', appris: ['panier'], lus: 90 })])
    })

    test('fin de flow sans fiche servie : fichiers non rattachés, la fiche auto est un brouillon, inscrit au journal', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      await launch($, w)
      await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
      const front = (await spawn($, 'Front panier')).agentId!
      const api = (await spawn($, 'API promo')).agentId!
      await $.tool.call({ tool: 'Read', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Promo.vue'), agentId: front, tool_use_id: 'r1' } as never)
      await w.clock.settle()
      w.status[front] = 'completed'
      w.status[api] = 'completed'
      await w.clock.advance(3000)
      await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
      expect(w.notified.join('\n')).toMatch(/brouillon « code-promo-panier »/)
      const graph = savedGraph(w) as unknown as { features: Record<string, { brouillon?: unknown }>; journal?: { cache: boolean; appris?: string[] }[] }
      expect(graph.features['code-promo-panier']?.brouillon).toBeDefined()
      expect(graph.journal).toEqual([expect.objectContaining({ cache: true, appris: ['code-promo-panier'] })])
    })

    test('L17 : un Edit pendant le flow fait revérifier le graphe au prochain appel, sans attendre 30 s', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      const { front } = await twoRunning($, w)
      await cacheCall($, { action: 'chercher', requete: 'panier' })
      const lsFiles = () => w.runs.filter(a => a.includes('ls-files')).length
      const before = lsFiles()
      await cacheCall($, { action: 'chercher', requete: 'promo' })
      expect(lsFiles()).toBe(before)
      await $.tool.call({ tool: 'Edit', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Promo.vue'), agentId: front, tool_use_id: 'e1' } as never)
      await cacheCall($, { action: 'chercher', requete: 'promo' })
      expect(lsFiles()).toBeGreaterThan(before)
    })

    test('outil cache : chercher et voisins créditent les fichiers listés, à poids réduit', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      await launch($, w)
      await cacheCall($, { action: 'chercher', requete: 'promo' })
      await cacheCall($, { action: 'voisins', chemin: 'components/Basket.vue' })
      const fc = w.states.flowCache as { servis: { p: string; par: string; poids?: number }[] }
      expect(fc.servis.some(h => h.p === 'components/Promo.vue' && h.par === 'lead' && h.poids !== undefined && h.poids < 1)).toBe(true)
    })

    test('zone grise : Haiku tranche, la confirmation dit « proposée par Haiku »', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      // Une fiche que la demande touche à peine (« validation ») : ni nette, ni absente.
      await cacheCall($, { action: 'apprendre', feature: 'reduction', titre: 'Remises', alias: ['remise', 'validation'], fichiers: [{ p: 'components/Promo.vue', role: 'coeur' }] })
      await cacheCall($, { action: 'apprendre', feature: 'paiement', titre: 'Paiement', alias: ['carte'], fichiers: [{ p: 'components/Basket.vue', role: 'coeur' }] })
      w.haiku.reply = 'reduction'
      w.ctl.answer = 'Utiliser'
      await launch($, w)
      expect(w.haiku.prompts.length).toBe(1)
      expect(w.haiku.prompts[0]).toMatch(/- reduction · Remises/)
      expect(w.asked[0]).toMatch(/« Remises » \(proposée par Haiku\)/)
      expect((w.states.flowCache as { feature?: string }).feature).toBe('reduction')
    })

    test('zone grise : Haiku répond « aucune », aucune question, aucune fiche', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      await cacheCall($, { action: 'apprendre', feature: 'reduction', titre: 'Remises', alias: ['remise', 'validation'], fichiers: [{ p: 'components/Promo.vue', role: 'coeur' }] })
      await cacheCall($, { action: 'apprendre', feature: 'paiement', titre: 'Paiement', alias: ['carte'], fichiers: [{ p: 'components/Basket.vue', role: 'coeur' }] })
      w.haiku.reply = 'aucune'
      await launch($, w)
      expect(w.haiku.prompts.length).toBe(1)
      expect(w.asked.filter(q => /Je pense qu’il s’agit/.test(q))).toEqual([])
      expect((w.states.flowCache as { feature?: string }).feature).toBeUndefined()
    })

    test('cache désactivé : le flow entre quand même au journal d’un graphe existant (population « sans cache »)', { options: { cache: false } }, async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      // Le graphe existe déjà (construit par /revo-flow cache) ; le flow ne le construit pas.
      await run($, 'cache')
      const { front, api } = await twoRunning($, w)
      await $.tool.call({ tool: 'Read', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Promo.vue'), limit: 10, agentId: front, tool_use_id: 'r1' } as never)
      await w.clock.settle()
      w.status[front] = 'completed'
      w.status[api] = 'completed'
      await w.clock.advance(3000)
      await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
      const graph = JSON.parse(Object.entries(w.disk).find(([k, t]) => k.endsWith('.json') && t.includes('"journal"'))![1]) as { journal: { cache: boolean; lus: number }[] }
      expect(graph.journal).toEqual([expect.objectContaining({ cache: false, lus: 90 })])
    })

    test('brief : « Ignorer » ne sert pas la fiche, le brief court part quand même', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      await $.tool.call({ tool: 'mcp__revo-flow__cache', action: 'apprendre', feature: 'panier', titre: 'Panier', alias: ['panier'], fichiers: [{ p: 'components/Basket.vue' }] } as never)
      w.ctl.answer = 'Ignorer'
      const started = await launch($, w)
      expect(started.context?.length).toBe(2)
      const fc = w.states.flowCache as { servis: unknown[]; feature?: string }
      expect(fc.servis).toEqual([])
      expect(fc.feature).toBeUndefined()
      // Sans fiche servie, les agents n'ont pas d'extrait (seulement leurs consignes).
      w.ctl.answer = 'Lancer'
      await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
      await spawn($, 'Front panier')
      expect(w.prompts[0]).toMatch(/# Tes tâches/)
      expect(w.prompts[0]).not.toMatch(/# Cache revo-flow — fiche/)
    })

    test('flow avec cache : chaque agent reçoit l’extrait de la fiche servie, compté à son nom', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      await cacheCall($, {
        action: 'apprendre',
        feature: 'panier',
        titre: 'Panier et code promo',
        alias: ['panier', 'code promo'],
        resume: 'Le panier et son code promo.',
        fichiers: [{ p: 'components/Basket.vue', role: 'coeur' }, { p: 'components/Promo.vue', role: 'ui' }],
        pieges: [{ txt: 'Le total se recalcule après la promo', p: 'components/Basket.vue' }],
      })
      w.ctl.answer = 'Utiliser'
      await launch($, w)
      w.ctl.answer = 'Lancer'
      await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
      const before = (w.states.flowCache as { injecte: number }).injecte
      await spawn($, 'Front panier')
      // Après les consignes : l'extrait (en-tête, fichiers de sa mission, pièges, ligne d'outil).
      expect(w.prompts[0]).toMatch(/# Tes tâches[\s\S]*# Cache revo-flow — fiche « panier : Panier et code promo » \(✓ fraîche/)
      expect(w.prompts[0]).toMatch(/- components\/Basket\.vue · coeur/)
      expect(w.prompts[0]).toMatch(/Le total se recalcule après la promo/)
      expect(w.prompts[0]).toMatch(/feature « panier » pour la fiche entière/)
      const fc = w.states.flowCache as { servis: { p: string; par: string }[]; injecte: number }
      expect(fc.servis.filter(h => h.par === 'front-panier').map(h => h.p)).toEqual(['components/Basket.vue'])
      expect(fc.injecte).toBeGreaterThan(before)
    })

    test('coffre et cache : dans le prompt d’un agent, l’extrait du coffre vient après celui du cache et avant les papercuts', { options: { coffre: native(os, 'Obsidian', 'Cerveau') } }, async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      const vault = native(os, 'Obsidian', 'Cerveau')
      w.stats[diskKey(vault)] = { kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
      w.lists[diskKey(vault)] = Object.entries(NOTES_COFFRE).map(([name, t]) => ({ name, kind: 'file', size: t.length, mtimeMs: 1, isLink: false }))
      for (const [nom, t] of Object.entries(NOTES_COFFRE)) w.disk[diskKey(`${vault}${os.sep}${nom}`)] = t
      await $.tool.call({ tool: 'mcp__revo-flow__papercut', quoi: 'Lancer le lint', obtenu: 'Option inconnue' } as never)
      await cacheCall($, { action: 'apprendre', feature: 'panier', titre: 'Panier et code promo', alias: ['panier', 'code promo'], resume: 'Le panier et son code promo.', fichiers: [{ p: 'components/Basket.vue', role: 'coeur' }] })
      w.ctl.answer = 'Utiliser'
      await launch($, w)
      w.ctl.answer = 'Lancer'
      await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
      await spawn($, 'Front panier')
      const p = w.prompts[0]!
      const cache = p.indexOf('# Cache revo-flow — fiche « panier')
      const coffre = p.indexOf('# Coffre « Cerveau » : notes liées à ta mission')
      const papercuts = p.indexOf('Papercuts connus du projet')
      expect(cache).toBeGreaterThan(0)
      expect(coffre).toBeGreaterThan(cache)
      expect(papercuts).toBeGreaterThan(coffre)
      expect(p.slice(coffre, papercuts)).toMatch(/- Panier \(Panier\.md\)/)
    })

    test('outil cache, rafraichir : une fiche partiellement périmée est signalée, puis redevient fraîche', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      await cacheCall($, {
        action: 'apprendre',
        feature: 'panier',
        titre: 'Panier',
        resume: 'Le panier.',
        fichiers: [{ p: 'components/Basket.vue', role: 'coeur' }, { p: 'components/Promo.vue', role: 'ui' }],
      })
      // Promo.vue change (moins de la moitié des tokens de la fiche) ; le graphe se rafraîchit au plus toutes les 30 s.
      w.tracked['components/Promo.vue'] = 'c3c3c3c3c3c3'
      await w.clock.advance(31_000)
      const shown = await cacheCall($, { action: 'feature', feature: 'panier' })
      expect(shown).toMatch(/⚠ Modifiés depuis l'apprentissage : components\/Promo\.vue/)
      expect(shown).toMatch(/action rafraichir \(feature, fichiers = ceux relus\)/)
      const r = await cacheCall($, { action: 'rafraichir', feature: 'panier', fichiers: [{ p: 'components/Promo.vue' }, { p: 'components/Inconnu.vue' }] })
      expect(r).toMatch(/fiche « panier » rafraîchie : 1 fichier ; fiche redevenue fraîche\./)
      expect(r).toMatch(/Chemins inconnus de la fiche \(ignorés\) : components\/Inconnu\.vue/)
      const f = savedGraph(w).features.panier!
      expect(f.fichiers.find(x => x.p === 'components/Promo.vue')!.h.startsWith('c3c3c3c3c3c3')).toBe(true)
      expect(f.perime).toEqual([])
      expect(f.resume).toBe('Le panier.')
      expect(await cacheCall($, { action: 'rafraichir', feature: 'panier' })).toMatch(/« fichiers » manquants/)
    })

    test('outil cache, diff : le diff des fichiers modifiés depuis l’apprentissage, par fiche ou par chemin', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      await cacheCall($, { action: 'apprendre', feature: 'panier', titre: 'Panier', fichiers: [{ p: 'components/Basket.vue', role: 'coeur' }] })
      expect(await cacheCall($, { action: 'diff', feature: 'panier' })).toMatch(/aucun fichier modifié, rien à comparer/)
      w.tracked['components/Basket.vue'] = 'd4d4d4d4d4d4'
      w.gitDiff.out = 'diff --git a/x b/x\nindex a1a1a1a..d4d4d4d 100644\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n <template><Promo /></template>\n-// panier\n+// panier promo\n'
      await w.clock.advance(31_000)
      const r = await cacheCall($, { action: 'diff', feature: 'panier' })
      expect(r).toMatch(/### components\/Basket\.vue \(\+1\/-1 lignes\)/)
      expect(r).toMatch(/@@ -1,3 \+1,3 @@/)
      expect(r).toMatch(/\+\/\/ panier promo/)
      expect(r).not.toMatch(/index a1a1a1a/)
      const argv = w.gitDiff.calls[0]!
      expect(argv.some(x => x.startsWith('a1a1a1a1a1a1'))).toBe(true)
      expect(argv.some(x => x.startsWith('d4d4d4d4d4d4'))).toBe(true)
      const byPath = await cacheCall($, { action: 'diff', chemin: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue') })
      expect(byPath).toMatch(/### components\/Basket\.vue \(\+1\/-1 lignes\)/)
      expect(await cacheCall($, { action: 'diff', chemin: 'components/Promo.vue' })).toMatch(/pas de fiche ne connaît components\/Promo\.vue/)
    })

    test('outil cache, apprendre partiel : les champs absents gardent leur valeur, la correction devient un piège', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      await cacheCall($, {
        action: 'apprendre',
        feature: 'panier',
        titre: 'Panier',
        alias: ['basket'],
        resume: 'Le panier.',
        flux: ['Saisie du code', 'Validation côté API'],
        entrees: ['components/Basket.vue'],
        fichiers: [{ p: 'components/Basket.vue', role: 'coeur' }],
        pieges: [{ txt: 'Le total arrondit au centime' }],
        deps: ['paiement'],
      })
      expect(await cacheCall($, { action: 'apprendre', feature: 'panier', corrections: ['la validation se fait à l’envoi, pas à la frappe'] })).toMatch(/apprise \(1 fichier\)/)
      const f = savedGraph(w).features.panier!
      expect(f.flux).toEqual(['Saisie du code', 'Validation côté API'])
      expect(f.entrees).toEqual(['components/Basket.vue'])
      expect(f.deps).toEqual(['paiement'])
      expect(f.alias).toEqual(['basket'])
      expect(f.resume).toBe('Le panier.')
      expect(f.fichiers.map(x => x.p)).toEqual(['components/Basket.vue'])
      expect(f.pieges.map(x => x.txt)).toEqual(['Corrigé : la validation se fait à l’envoi, pas à la frappe', 'Le total arrondit au centime'])
    })

    test('outil cache, apprendre sans fichier connu : fiche refusée, rien écrit ; les entrées ne sont pas des chemins', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      const r = await cacheCall($, {
        action: 'apprendre',
        feature: 'fantome',
        titre: 'Fantôme',
        entrees: ['/revo-flow stop'],
        fichiers: [{ p: 'lib/inconnu.dart', role: 'coeur' }],
      })
      expect(r).toMatch(/fiche « fantome » refusée : aucun fichier valide/)
      expect(r).toMatch(/Chemins rejetés, inconnus du projet : lib\/inconnu\.dart"/)
      expect(savedGraph(w)?.features.fantome).toBeUndefined()
    })

    test('/revo-flow cache build <feature> : coût confirmé, agent revo-flow-cache lancé hors flow', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      w.ctl.answer = 'Construire'
      const text = await run($, 'cache build panier')
      expect(w.asked[0]).toMatch(/Construire la fiche « panier » pour ui-vel : ≈ 0,\d\d €/)
      expect(text).toMatch(/construction de « panier » lancée en arrière-plan/)
      expect(w.prompts[0]).toMatch(/Construis la fiche de la feature « panier » du projet « ui-vel »/)
      expect(w.prompts[0]).toContain(`projet = "${rootOf(os).replace(/\\/g, '/')}"`)
      // Ni flow, ni demande envoyée : la construction vit à côté.
      expect(w.states.flow ?? null).toBeNull()
      expect(w.sent).toEqual([])
    })

    test('/revo-flow cache build <feature> annulé : aucun agent', async ($, on) => {
      const w = world(on, os)
      seedProject(w, os)
      w.ctl.answer = 'Annuler'
      expect(await run($, 'cache build panier')).toMatch(/construction annulée/)
      expect(w.prompts).toEqual([])
    })
  })
}

test('LEAD_BRIEF : cache d’abord (une carte, pas la vérité), extrait aux agents, « apprendre » avant de conclure', () => {
  expect(LEAD_BRIEF).toMatch(/commence par le cache revo-flow/)
  expect(LEAD_BRIEF).toMatch(/carte, pas la vérité/)
  expect(LEAD_BRIEF).toMatch(/extrait de fiche du cache qui le concerne/)
  expect(LEAD_BRIEF).toMatch(/mcp__revo-flow__cache action « apprendre »/)
  expect(LEAD_BRIEF).toMatch(/revo-flow ajoute lui-même son modèle, son effort, sa liste de tâches et l'extrait de fiche/)
  // Une consigne ne se répète pas : chaque redite coûte des tokens à chaque flow et à chaque compaction.
  expect(LEAD_BRIEF.match(/carte, pas la vérité/g)).toHaveLength(1)
  expect(LEAD_BRIEF.match(/nom exact/g)).toHaveLength(1)
  expect(LEAD_BRIEF).toMatch(/action « rafraichir » \(feature, fichiers relus\)/)
  expect(leadBrief(false)).not.toMatch(/cache|rafraichir|extrait/i)
  expect(leadBrief(false)).toMatch(/1\. Plan : lis toi-même la demande/)
})

test('agentBrief : le paragraphe du cache (chercher, voisins, diff, rafraichir) seulement avec le cache', () => {
  const a = agentOf({ tasks: [{ title: 'Lire', kind: 'analyse', status: 'pending' }] })
  const brief = agentBrief(a)
  expect(brief).toMatch(/Cache revo-flow \(outil mcp__revo-flow__cache\) : avant d'explorer, action chercher/)
  expect(brief).toMatch(/voisins avant un grep « qui utilise X »/)
  expect(brief).toMatch(/action diff pour voir ce qui a changé[\s\S]*rafraichir \(feature, fichiers relus\)[\s\S]*apprendre avec corrections/)
  expect(brief).toMatch(/carte, pas la vérité/)
  expect(agentBrief(a, false)).not.toMatch(/cache|voisins|rafraichir/i)
})

test('flowRecap : la ligne du cache après l’état des agents ; sans cache, aucune consigne sur le cache', () => {
  const flow = { id: '1', request: 'r', title: 'T', summary: '', phase: 'running', startedAt: 0, agents: [] } as unknown as Flow
  const line = 'Cache revo-flow (ui-vel) : fiche servie « panier » ; features connues : panier, promo.'
  expect(flowRecap(flow, line).endsWith(line)).toBe(true)
  expect(flowRecap(flow, false)).not.toMatch(/cache/i)
})

// ── Fonctions pures ──────────────────────────────────────────────────────

const agentOf = (over: Partial<FlowAgent>): FlowAgent =>
  ({
    key: 'front-panier',
    name: 'Front panier',
    model: 'sonnet',
    effort: 'medium',
    status: 'running',
    tasks: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    costUsd: 0,
    ...over,
  }) as unknown as FlowAgent

test('attente, logique pure : applyStep, pauseTasks, allFinished, findAgent, agentBrief, flowRecap', () => {
  const t = (title: string, status: string) => ({ title, kind: 'codage', status }) as never
  const tasks = [t('A', 'completed'), t('B', 'pending'), t('C', 'pending')]
  expect(applyStep(tasks, 2, 'attente')?.map(x => x.status)).toEqual(['completed', 'in_progress', 'pending'])
  expect(pauseTasks([t('A', 'completed'), t('B', 'in_progress'), t('C', 'failed')]).map(x => x.status)).toEqual(['completed', 'pending', 'failed'])
  const flow = (statuses: string[]) => ({ agents: statuses.map(s => agentOf({ status: s as never })) }) as unknown as Flow
  expect(allFinished(flow(['done', 'blocked']))).toBe(true)
  expect(allFinished(flow(['failed', 'blocked']))).toBe(true)
  expect(allFinished(flow(['running', 'blocked']))).toBe(false)
  expect(allFinished(flow(['waiting', 'done']))).toBe(false)
  const agents = [agentOf({}), agentOf({ key: 'api-promo', name: 'API promo' })]
  expect(findAgent(agents, '« API Promo »', 'front-panier')?.key).toBe('api-promo')
  expect(findAgent(agents, 'l’agent api-promo', 'front-panier')?.key).toBe('api-promo')
  expect(findAgent(agents, 'Front panier', 'front-panier')).toBeUndefined()
  expect(findAgent(agents, 'Quelqu’un')).toBeUndefined()
  const brief = agentBrief(agentOf({ tasks: [t('Lire', 'pending')] }), true, ['API promo', 'Tests'])
  expect(brief).toMatch(/"attente" avec "attend" = le nom de l'agent du plan dont tu dépends/)
  expect(brief).toMatch(/revo-flow te relancera quand il aura fini/)
  expect(brief).toMatch(/"echec" seulement pour ce que tu ne peux pas faire du tout/)
  expect(brief).toMatch(/Les autres agents du plan \(à nommer dans "attend"\) : « API promo », « Tests »\./)
  expect(agentBrief(agentOf({ tasks: [t('Lire', 'pending')] }))).not.toMatch(/Les autres agents/)
  const recap = flowRecap({
    id: '1',
    request: 'r',
    title: 'T',
    summary: '',
    phase: 'running',
    startedAt: 0,
    agents: [agentOf({ status: 'blocked', waitingFor: { key: 'api-promo', name: 'API promo', since: 0 }, tasks: [t('Coder', 'pending')] })],
  } as unknown as Flow)
  expect(recap).toMatch(/« Front panier » .*\[en attente de « API promo »\] — reste : Coder/)
})

test('fmtDuration : secondes, minutes, heures', () => {
  expect(fmtDuration(0)).toBe('0 s')
  expect(fmtDuration(45_000)).toBe('45 s')
  expect(fmtDuration(59_600)).toBe('1 m 00')
  expect(fmtDuration(192_000)).toBe('3 m 12')
  expect(fmtDuration(3_840_000)).toBe('1 h 04')
  expect(fmtDuration(-5)).toBe('0 s')
})

test('remainingTasks : ni faites ni en échec', () => {
  const t = (title: string, status: string) => ({ title, kind: 'codage', status }) as never
  const a = agentOf({ tasks: [t('A', 'completed'), t('B', 'in_progress'), t('C', 'failed'), t('D', 'pending')] })
  expect(remainingTasks(a).map(x => x.title)).toEqual(['B', 'D'])
})

test('matchAgent : par nom, sans repli ; un Agent hors plan renvoie undefined', () => {
  const agents = [agentOf({ key: 'front-panier', status: 'waiting' }), agentOf({ key: 'api-promo', name: 'API promo', status: 'waiting' })]
  expect(matchAgent(agents, 'Front panier')?.key).toBe('front-panier')
  expect(matchAgent(agents, 'API promo')?.key).toBe('api-promo')
  expect(matchAgent(agents, 'Explorer le code')).toBeUndefined()
  expect(matchAgent(agents, '', undefined)).toBeUndefined()
  expect(matchAgent([{ ...agents[0]!, agentId: 'x' }], 'Front panier')).toBeUndefined()
  // Mots entiers seulement : une clé courte ne capte pas un Agent hors plan qui la contient par hasard.
  const short = [agentOf({ key: 'api', name: 'API', status: 'waiting' })]
  expect(matchAgent(short, 'Revue rapide')).toBeUndefined()
  expect(matchAgent(short, 'API : routes')?.key).toBe('api')
  expect(matchAgent(agents, 'Explorer le front')).toBeUndefined()
  expect(matchAgent(agents, 'panier front-panier')?.key).toBe('front-panier')
})

test('agentBrief : un seul step par tâche, tâches déjà faites cochées à la relance, cache selon les fiches', () => {
  const t = (title: string, status: string) => ({ title, kind: 'codage', status }) as never
  const fresh = agentBrief(agentOf({ tasks: [t('Lire', 'pending'), t('Coder', 'pending')] }), 'fiches')
  expect(fresh).toMatch(/"fait" est inutile/)
  expect(fresh).not.toMatch(/Reprise/)
  expect(fresh).toMatch(/action chercher/)
  const again = agentBrief(agentOf({ tasks: [t('Lire', 'completed'), t('Coder', 'pending')] }), 'graphe')
  expect(again).toMatch(/1\. Lire ✓ déjà faite\n2\. Coder\n/)
  expect(again).toMatch(/Reprise : les tâches cochées ✓/)
  expect(again).toMatch(/pas encore de fiche de feature/)
  expect(again).not.toMatch(/action chercher/)
  expect(agentBrief(agentOf({ tasks: [t('Lire', 'pending')] }), false)).not.toMatch(/cache/i)
})

test('planQuestion : titre, une ligne par agent, question finale', () => {
  const parsed = parsePlan(PLAN as never)
  if (!('plan' in parsed)) throw new Error('plan invalide')
  const q = planQuestion(parsed.plan)
  expect(q.split('\n')[0]).toBe('Plan « Code promo panier » : 2 agents.')
  expect(q).toMatch(/• Front panier — Sonnet 5\.5, effort medium, 3 tâches/)
  expect(q).toMatch(/• API promo — Opus 5\.5, effort high, 7 tâches/)
  expect(q.endsWith('Lancer ce plan ?')).toBe(true)
})

test('planMarkdown : titre, résumé, un chapitre par agent ; la meta seulement pour le fichier', () => {
  const parsed = parsePlan(PLAN as never)
  if (!('plan' in parsed)) throw new Error('plan invalide')
  const preview = planMarkdown(parsed.plan)
  expect(preview).toMatch(/^# Code promo panier\n\nUn champ code promo dans le panier, validé côté GraphQL\.\n\n\*\*2 agents · 10 tâches\*\*/)
  expect(preview).toMatch(/\*Champ et affichage\*/)
  expect(preview).toMatch(/7\. Synthèse `\w+`\n$/)
  expect(preview).not.toMatch(/Demande/)
  const file = planMarkdown(parsed.plan, { request: 'la demande', project: 'ui-vel', branch: 'main', date: '2026-10-17 09:00' })
  expect(file).toMatch(/\*\*Demande\*\* : la demande {2}\n\*\*Projet\*\* : ui-vel · main {2}\n\*\*Posé le\*\* : 2026-10-17 09:00/)
})

test('flowRecap : rôle d’orchestrateur, phase, et ce qui reste à chaque agent', () => {
  const t = (title: string, status: string) => ({ title, kind: 'codage', status }) as never
  const flow = {
    id: '1',
    request: 'r',
    title: 'Code promo panier',
    summary: 'Un champ code promo.',
    phase: 'running',
    startedAt: 0,
    agents: [
      agentOf({ tasks: [t('Lire', 'completed'), t('Coder', 'pending')] }),
      agentOf({ key: 'api', name: 'API promo', model: 'opus', effort: 'high', tasks: [t('Tout', 'completed')] }),
    ],
  } as unknown as Flow
  const r = flowRecap(flow)
  expect(r).toMatch(/orchestrateur/)
  expect(r).toMatch(/Code promo panier » — phase : agents au travail/)
  expect(r).toMatch(/Plan : Un champ code promo\./)
  expect(r).toMatch(/« Front panier » \(Sonnet 5\.5, effort medium\) \[running\] — reste : Coder/)
  expect(r).toMatch(/« API promo » .* plus rien à faire/)
  expect(flowRecap({ ...flow, agents: [], summary: '' })).toMatch(/Aucun agent prévu/)
})

test('bashReadFile : le fichier d’une lecture simple (cat, sed -n, head, tail), rien pour le reste', () => {
  expect(bashReadFile('cat components/Basket.vue')).toBe('components/Basket.vue')
  expect(bashReadFile('cat -n "dossier avec espace/a.ts"')).toBe('dossier avec espace/a.ts')
  expect(bashReadFile("sed -n '10,40p' hooks/lib.ts")).toBe('hooks/lib.ts')
  expect(bashReadFile('head -n 50 README.md')).toBe('README.md')
  expect(bashReadFile('head -50 README.md')).toBe('README.md')
  expect(bashReadFile('tail -n 20 hooks/register.tsx')).toBe('hooks/register.tsx')
  // Tube, enchaînement, redirection, substitution, glob, plusieurs fichiers, sed sans -n, autre commande : non attribuable.
  expect(bashReadFile('cat a.ts | grep x')).toBeUndefined()
  expect(bashReadFile('cat a.ts && cat b.ts')).toBeUndefined()
  expect(bashReadFile('cat a.ts; ls')).toBeUndefined()
  expect(bashReadFile('cat a.ts > b.ts')).toBeUndefined()
  expect(bashReadFile('cat $HOME/a.ts')).toBeUndefined()
  expect(bashReadFile('cat *.ts')).toBeUndefined()
  expect(bashReadFile('cat a.ts b.ts')).toBeUndefined()
  expect(bashReadFile("sed 's/a/b/' a.ts")).toBeUndefined()
  expect(bashReadFile('sed -i -n 1p a.ts')).toBeUndefined()
  expect(bashReadFile('grep -n x a.ts')).toBeUndefined()
  expect(bashReadFile('')).toBeUndefined()
})

test('vues, mesure du cache : lus par flow des groupes non vides, et la feature qui gagne le plus', () => {
  const pop = (flows: number, lus: number) => ({ flows, lus })
  const stats = (mesure: CacheStats['mesure']) => ({ mesure }) as unknown as CacheStats
  const vide = { sans: pop(0, 0), sansFiche: pop(0, 0), avecFiche: pop(0, 0), parFeature: [] }
  expect(measureLine(stats(vide))).toBeUndefined()
  expect(bestFeatureLine(stats(vide))).toBeUndefined()
  const m = {
    sans: pop(4, 12_000),
    sansFiche: pop(0, 0),
    avecFiche: pop(3, 5_000),
    parFeature: [
      { id: 'panier', avant: pop(2, 20_000), apres: pop(3, 6_000) },
      { id: 'paiement', avant: pop(1, 10_000), apres: pop(1, 9_000) },
    ],
  }
  const line = measureLine(stats(m))!
  expect(line).toMatch(/^Lus par flow : sans cache .+ \(4\) · avec fiche .+ \(3\)$/)
  expect(line).not.toMatch(/sans fiche/)
  expect(measureLine(stats(m), true)).toMatch(/^Lus\/flow : sans .+ \(4\) · fiche .+ \(3\)$/)
  expect(bestFeatureLine(stats(m))).toMatch(/^« panier » : .+ → .+ lus\/flow \(−70 %\) · 2 → 3 flows$/)
  expect(bestFeatureLine(stats(m), true)).not.toMatch(/flows$/)
})

// ── Vérification du flow (v2) ────────────────────────────────────────────

const PKG = JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' }, devDependencies: { typescript: '5.6.0' } })
const RED = { exitCode: 2, stdout: "components/Basket.vue(3,5): error TS2322: Type 'string' is not assignable to type 'number'.\n", stderr: '' }
const GREEN = { exitCode: 0, stdout: '', stderr: '' }
const stop = async ($: Engine, extra: Record<string, unknown> = {}) => (await $.classic.Stop({ stop_hook_active: false, ...extra } as never)) as { block?: string }

/** Un projet avec un script typecheck (tsc) : revo-flow le propose au lancement. */
const seedVerif = (w: ReturnType<typeof world>, os: Os) => {
  w.disk[diskKey(`${rootOf(os)}/package.json`)] = PKG
  // Le fichier que les agents modifient : la portée ne garde que les fichiers qui existent encore.
  w.disk[diskKey(native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'))] = '<template />'
}

/** /revo-flow avec les commandes confirmées (Utiliser), le plan validé et les deux agents lancés. */
async function launchVerif($: Engine, w: ReturnType<typeof world>) {
  w.ctl.answer = 'Utiliser'
  await launch($, w)
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  return { front, api }
}

for (const os of OSES) {
  describe(`vérification (${os.nom})`, () => {
    test('commandes confirmées, porte rouge bloquante 3 fois, puis la question ; « non vérifié » accepté au journal', async ($, on) => {
      const w = world(on, os)
      seedVerif(w, os)
      const { front, api } = await launchVerif($, w)
      // La question des commandes : la commande exacte, sa portée, sa source.
      expect(w.asked[0]!).toMatch(/revo-flow a trouvé ces vérifications pour ui-vel/)
      expect(w.asked[0]!).toMatch(/npx tsc --noEmit/)
      expect(w.asked[0]!).toMatch(/Utiliser.*Ajuster.*Pas de vérification/)
      // La consigne de chaque agent : pas de vérification par agent, la porte le fait une fois à la fin.
      expect(w.prompts[0]).toMatch(/Ne lance pas toi-même le lint, le typage ni les tests du projet : revo-flow les lance une seule fois/)
      expect(w.prompts[0]).not.toMatch(/action lancer sur tes fichiers/)
      // La base de référence a tourné en fond, sur le projet entier (vert au commit de départ).
      expect((w.states.verif as { base: string }).base).toBe('prete')
      expect(w.runs.some(r => r.includes('tsc'))).toBe(true)

      await $.tool.call({ tool: 'Edit', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'), agentId: front, tool_use_id: 'u1' } as never)
      w.verifRun.tsc = RED
      await endTurn($, w, front, 'completed')
      await endTurn($, w, api, 'completed')
      // La porte est partie à toReview ; la ligne d'état a montré la commande en cours.
      expect(w.statuses.some(x => /^revo-flow : typecheck…/.test(x ?? ''))).toBe(true)

      // Un tour qui attend ses agents n'est pas une conclusion : rien ne bloque.
      expect((await stop($, { background_tasks: [{ id: 'b', type: 'subagent', status: 'running', description: 'x' }] })).block).toBeUndefined()
      for (const n of [1, 2, 3]) {
        const r = await stop($, { stop_hook_active: n > 1 })
        expect(r.block).toMatch(new RegExp(`Vérification revo-flow : rouge \\(tentative ${n}/3\\)`))
        expect(r.block).toMatch(/components\/Basket\.vue[\s\S]*TS2322/)
        expect(r.block).toMatch(/action exception, avec motif/)
      }
      // Plafond : la question de fin ; « Une tentative de plus » rend un block de plus.
      w.ctl.answer = 'Une tentative de plus'
      expect((await stop($, { stop_hook_active: true })).block).toMatch(/tentative 4\/4/)
      expect(w.asked.at(-1)!).toMatch(/La vérification reste rouge après 4 tentatives : 1 erreur nouvelle de typecheck dans components\/Basket\.vue/)
      expect(w.asked.at(-1)!).toMatch(/Terminer non vérifié.*Une tentative de plus.*Voir le détail/)
      w.ctl.answer = 'Terminer non vérifié'
      expect((await stop($, { stop_hook_active: true })).block).toBeUndefined()
      await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
      await w.clock.settle()
      expect(w.notified.join('\n')).toMatch(/« Code promo panier » terminé · non vérifié \(typecheck ✗\) · accepté/)
      expect(await run($, 'historique')).toMatch(/Code promo panier \(ui-vel\) · .* · vérif ✗ accepté/)
    })

    test('porte rouge puis corrigée : le block cède, « vérifié ✓ » dans la notification et l’historique', async ($, on) => {
      const w = world(on, os)
      seedVerif(w, os)
      const { front, api } = await launchVerif($, w)
      const file = native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue')
      await $.tool.call({ tool: 'Edit', file_path: file, agentId: front, tool_use_id: 'u1' } as never)
      w.verifRun.tsc = RED
      await endTurn($, w, front, 'completed')
      await endTurn($, w, api, 'completed')
      expect((await stop($)).block).toMatch(/rouge \(tentative 1\/3\)/)
      expect(w.states.verif).toMatchObject({ etat: 'rouge', tentative: 1 })
      // La sortie complète (bouton Détail) : sous ~/.claude/revo-flow/verif, dans un dossier daté (la purge garde les 20 derniers par nom).
      expect((w.states.verif as { detail?: string }).detail).toMatch(/\/\.claude\/revo-flow\/verif\/20261012T090000-\d+[\\/]typecheck\.txt$/)
      // L'orchestrateur corrige : la porte suivante tourne sur le nouvel état.
      w.verifRun.tsc = GREEN
      await $.tool.call({ tool: 'Edit', file_path: file, tool_use_id: 'u2' } as never)
      expect((await stop($, { stop_hook_active: true })).block).toBeUndefined()
      expect(w.states.verif).toMatchObject({ etat: 'vert' })
      await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
      await w.clock.settle()
      expect(w.notified.join('\n')).toMatch(/terminé · vérifié ✓/)
      expect(await run($, 'historique')).toMatch(/· vérif ✓/)
    })

    test('verif lancer : un sous-agent ne lance rien, seule la porte vérifie, une fois ; resultat avant la porte', async ($, on) => {
      const w = world(on, os)
      seedVerif(w, os)
      const { front } = await launchVerif($, w)
      await $.tool.call({ tool: 'Edit', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'), agentId: front, tool_use_id: 'u1' } as never)
      w.verifRun.tsc = RED
      const avant = w.runs.filter(r => r.includes('tsc')).length
      const r = JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'lancer', agentId: front } as never))
      expect(r).toMatch(/pas de vérification par agent/)
      // Aucune commande lancée pour l'agent : ni typage, ni tests.
      expect(w.runs.filter(r => r.includes('tsc')).length).toBe(avant)
      expect(JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'resultat' } as never))).toMatch(/aucune porte encore lancée/)
      // Les actions de décision sont à l'orchestrateur.
      expect(JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'exception', motif: 'x', agentId: front } as never))).toMatch(/réservée à l’orchestrateur/)
    })

    test('porte rouge : l’agent renvoyé corriger par SendMessage reçoit une tâche de plus, en cours, puis faite', async ($, on) => {
      const w = world(on, os)
      seedVerif(w, os)
      const { front, api } = await launchVerif($, w)
      await $.tool.call({ tool: 'Edit', file_path: native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue'), agentId: front, tool_use_id: 'u1' } as never)
      w.verifRun.tsc = RED
      await endTurn($, w, front, 'completed')
      await endTurn($, w, api, 'completed')
      expect((await stop($)).block).toMatch(/rouge \(tentative 1\/3\)/)
      const avant = agentIn(w, 'front-panier').tasks.length
      expect(agentIn(w, 'front-panier').tasks.every(t => t.status === 'completed')).toBe(true)
      // L'orchestrateur renvoie l'agent corriger, avec son id.
      await $.tool.call({ tool: 'SendMessage', to: front, message: 'Corrige le TS2322 de Basket.vue.' } as never)
      await $.turn.start({ turnId: 'r1', agentId: front } as never)
      const a = agentIn(w, 'front-panier')
      expect(a.status).toBe('running')
      expect(a.tasks.length).toBe(avant + 1)
      expect(a.tasks.at(-1)).toEqual({ title: 'Corriger la porte (typecheck)', kind: 'codage', status: 'in_progress' })
      expect(w.toasts.some(t => /« Front panier » reprend : Corriger la porte \(typecheck\)/.test(t))).toBe(true)
      // Sa fin coche la reprise.
      await endTurn($, w, front, 'completed')
      expect(agentIn(w, 'front-panier').tasks.at(-1)!.status).toBe('completed')
    })

    test('un agent tenu fini que son travail de fond réveille, sans SendMessage : pas de tâche de plus', async ($, on) => {
      const w = world(on, os)
      seedVerif(w, os)
      const { front, api } = await launchVerif($, w)
      await endTurn($, w, front, 'waiting')
      const avant = agentIn(w, 'front-panier').tasks.length
      await $.turn.start({ turnId: 'r2', agentId: front } as never)
      expect(agentIn(w, 'front-panier').status).toBe('running')
      expect(agentIn(w, 'front-panier').tasks.length).toBe(avant)
      await endTurn($, w, api, 'completed')
    })
  })
}

test('vérification en observateur : la porte rouge ne bloque pas, le flow est journalisé « observé »', { options: { verif: 'observer' } }, async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = RED
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  expect((await stop($)).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/vérif observée : non vérifié \(typecheck ✗\)/)
  expect(await run($, 'historique')).toMatch(/· vérif observé/)
})

test('commandes : Échap à la question, pas de vérification pour ce flow ; Ajuster, la liste va à l’orchestrateur', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  w.ctl.answer = DISMISS
  await launch($, w)
  expect((w.states.verif as { mode: string }).mode).toBe('off')
  await run($, 'stop')
  w.ctl.answer = 'Ajuster'
  const r = await launch($, w)
  expect((r.context ?? []).join('\n')).toMatch(/l'utilisateur veut ajuster les commandes de vérification de ui-vel[\s\S]*typecheck \(typage, portée projet/)
  // La liste corrigée repasse par l'utilisateur.
  w.ctl.answer = 'Utiliser'
  const fixed = await $.tool.call({
    tool: 'mcp__revo-flow__verif',
    action: 'commandes',
    commandes: [{ id: 'typecheck', outil: 'typage', argv: ['npx', 'tsc', '--noEmit', '-p', 'tsconfig.app.json'], portee: 'projet', format: 'tsc' }],
  } as never)
  expect(JSON.stringify(fixed)).toMatch(/1 commande confirmée par l’utilisateur/)
  expect(w.asked.at(-1)!).toMatch(/tsconfig\.app\.json · orchestrateur/)
})

test('v3.17 : projet confirmé avant Deno, la porte redétecte ; seules les commandes deno nouvelles font reposer la question, une fois', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  const ci = '.github/workflows/ci.yml'
  const docker = (sous: string) => [`      - run: docker run --rm -v "$PWD:/repo" -w /repo \\`, '          denoland/deno:2.9.6 \\', `          ${sous} --frozen supabase/functions/`]
  w.disk[diskKey(`${ROOT}\\.github\\workflows\\ci.yml`)] = ['jobs:', '  deno:', '    steps:', ...docker('test'), ...docker('deno check')].join('\n')
  // Dossier caché, absent du graphe : la porte le liste sur le disque.
  w.lists[diskKey(`${ROOT}\\.github\\workflows`)] = [{ name: 'ci.yml', kind: 'file' }, { name: 'LISEZMOI.md', kind: 'file' }]
  w.ctl.answer = 'Utiliser'
  await launch($, w)
  expect(w.asked).toHaveLength(1)
  expect(w.asked[0]!).toMatch(/deno test \(Docker\) \(tout le projet, si un fichier supabase\/functions\/\*\*\/\*\.\{ts,/)
  expect(w.asked[0]!).toMatch(/Docker doit être lancé pendant la porte/)
  await run($, 'stop')

  // Le graphe d'un projet confirmé par la v3.16 : sans les commandes deno, sans version de détection, sans le workflow qu'elle ne voyait pas.
  const cle = Object.keys(w.disk).find(k => /\/graphs\/[^/]+\.json$/.test(k))!
  const verifDe = () => (JSON.parse(w.disk[cle]!) as { projet: { verif: ProjetVerif } }).projet.verif
  const g = JSON.parse(w.disk[cle]!) as { projet: { verif: ProjetVerif } }
  const { detection, ...ancien } = g.projet.verif
  expect(detection).toBe(2)
  expect(Object.keys(ancien.manifestes)).toContain(ci)
  const { [ci]: _ci, ...manifestes } = ancien.manifestes
  w.disk[cle] = JSON.stringify({ ...g, projet: { ...g.projet, verif: { ...ancien, manifestes, commandes: ancien.commandes.filter(c => !c.id.startsWith('deno-')) } } })
  await w.clock.advance(60_000)
  await launch($, w)
  expect(w.asked).toHaveLength(2)
  // w.asked garde l'appel AskUserQuestion en JSON : les sauts de ligne y sont échappés.
  expect(w.asked[1]!).toMatch(/"question":"Nouveau depuis ta dernière confirmation : deno check \(Docker\), deno test \(Docker\)\.\\n\\nrevo-flow a trouvé ces vérifications pour ui-vel :/)
  expect(verifDe().commandes.map(c => c.id)).toEqual(['typecheck', 'deno-check', 'deno-test'])
  expect(verifDe().detection).toBe(2)
  expect(Object.keys(verifDe().manifestes)).toContain(ci)
  await run($, 'stop')

  // Détection notée : plus de question. Graphe à jour mais sans version (deno déjà confirmé) : la version est notée sans question.
  await w.clock.advance(60_000)
  await launch($, w)
  await run($, 'stop')
  const h = JSON.parse(w.disk[cle]!) as { projet: { verif: ProjetVerif } }
  const { detection: _d, ...sansVersion } = h.projet.verif
  w.disk[cle] = JSON.stringify({ ...h, projet: { ...h.projet, verif: sansVersion } })
  await w.clock.advance(60_000)
  await launch($, w)
  expect(w.asked).toHaveLength(2)
  expect(verifDe().detection).toBe(2)
  expect(verifDe().commandes.map(c => c.id)).toEqual(['typecheck', 'deno-check', 'deno-test'])
})

test('verif off : ni outil verif, ni consigne de porte, ni question', { options: { verif: 'off' } }, async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  const r = await launch($, w)
  expect(w.registered).not.toContain('verif')
  expect((r.context ?? []).join('\n')).not.toMatch(/porte revo-flow|mcp__revo-flow__verif/)
  expect(w.asked).toEqual([])
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  await spawn($, 'Front panier')
  expect(w.prompts[0]).not.toMatch(/mcp__revo-flow__verif/)
})

const PLAN_V2 = {
  titre: 'Code promo panier',
  resume: 'Un champ code promo.',
  criteres: ['Un code promo expiré affiche une erreur sous le champ', 'Le total du panier est arrondi au centime'],
  agents: [
    { nom: 'Testeur', modele: 'sonnet', effort: 'high', taches: [{ titre: 'Tests de C1', type: 'test' }, { titre: 'Tests de C2', type: 'test' }] },
    { nom: 'Front panier', modele: 'sonnet', effort: 'medium', taches: [{ titre: 'Ajouter le champ', type: 'codage' }] },
    { nom: 'Vérificateur', type: 'revo-flow:verifier', modele: 'sonnet', effort: 'medium', taches: [{ titre: 'Juger les critères', type: 'review' }] },
  ],
}

for (const os of OSES) {
  test(`tests gelés (${os.nom}) : le testeur n’écrit que des tests, gelés à sa fin ; vérificateur en lecture seule, verdicts au panneau`, async ($, on) => {
    const w = world(on, os)
    await launch($, w)
    await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_V2 } as never)
    // La validation montre les critères et le coût du testeur et du vérificateur.
    expect(w.asked[0]!).toMatch(/Testeur — Sonnet 5\.5, effort high, 2 tâches \(testeur\)/)
    expect(w.asked[0]!).toMatch(/Critères d'acceptation \(2\) :[\s\S]*C1 Un code promo expiré[\s\S]*C2 Le total/)
    expect(w.asked[0]!).toMatch(/Coût estimé : testeur ≈ .* à .* · vérificateur ≈ /)
    const tester = (await spawn($, 'Testeur')).agentId!
    expect(w.prompts[0]).toMatch(/# Ton rôle : testeur revo-flow[\s\S]*- C1 : Un code promo expiré/)
    const testFile = native(os, 'Documents', 'Front', 'ui-vel', 'tests', 'promo.test.ts')
    const prodFile = native(os, 'Documents', 'Front', 'ui-vel', 'components', 'Basket.vue')
    expect((await $.tool.call({ tool: 'Write', file_path: testFile, agentId: tester, tool_use_id: 'w1' } as never)).deny).toBeUndefined()
    expect((await $.tool.call({ tool: 'Edit', file_path: prodFile, agentId: tester, tool_use_id: 'w2' } as never)).deny).toMatch(/n'est pas un fichier de test/)
    await endTurn($, w, tester, 'completed')
    expect(w.toasts.join('\n')).toMatch(/1 test de « Testeur » gelé/)
    // Gelé : ni un autre agent, ni l'orchestrateur n'y touchent.
    const front = (await spawn($, 'Front panier')).agentId!
    expect((await $.tool.call({ tool: 'Edit', file_path: testFile, agentId: front, tool_use_id: 'e1' } as never)).deny).toMatch(/test gelé/)
    expect((await $.tool.call({ tool: 'Edit', file_path: testFile, tool_use_id: 'e2' } as never)).deny).toMatch(/test gelé/)
    expect((await $.tool.call({ tool: 'Edit', file_path: prodFile, agentId: front, tool_use_id: 'e3' } as never)).deny).toBeUndefined()
    // Le dégel passe par l'utilisateur.
    w.ctl.answer = 'Garder gelé'
    expect(JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'degeler', fichiers: ['tests/promo.test.ts'], motif: 'le test attend un arrondi faux' } as never))).toMatch(/garde ces tests gelés/)
    // Le vérificateur passe après les autres (v3.6) : refusé tant que « Front panier » travaille, prêt quand il a fini.
    expect((await spawn($, 'Vérificateur')).deny).toMatch(/« Vérificateur » passe après « Front panier », qui n'a pas fini/)
    await endTurn($, w, front, 'completed')
    expect(w.sent.map(x => x.text).join('\n')).toMatch(/revo-flow : « Front panier » a fini : lance maintenant « Vérificateur »/)
    // Le vérificateur : sa tâche (critères, diff), son Bash filtré, ses verdicts au panneau.
    const verifier = (await spawn($, 'Vérificateur')).agentId!
    expect(w.prompts.at(-1)).toMatch(/# Vérification du flow[\s\S]*- C2 : Le total du panier/)
    expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf components', agentId: verifier, tool_use_id: 'b1' } as never)).deny).toMatch(/lecture seule/)
    expect((await $.tool.call({ tool: 'Bash', command: 'git diff --stat', agentId: verifier, tool_use_id: 'b2' } as never)).deny).toBeUndefined()
    const answer = '```json\n[{"id":"C1","verdict":"ok","preuve":"npx vitest run tests/promo.test.ts → ✓ C1"},{"id":"C2","verdict":"ko","preuve":"expected 10.005 to be 10.01"}]\n```'
    await $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId: 'v', reason: 'answer', agentId: verifier } as never)
    expect((w.states.verif as { criteres?: { total: number; ok: number } }).criteres).toMatchObject({ total: 2, ok: 1 })
    w.ctl.answer = 'Dégeler'
    expect(JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'degeler', fichiers: ['tests/promo.test.ts'], motif: 'le test attend un arrondi faux' } as never))).toMatch(/dégelé par l’utilisateur/)
    expect((await $.tool.call({ tool: 'Edit', file_path: testFile, agentId: front, tool_use_id: 'e4' } as never)).deny).toBeUndefined()
  })
}

test('test gelé modifié par Bash : la porte reste rouge sans l’accord de l’utilisateur', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  w.ctl.answer = 'Utiliser'
  await launch($, w)
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_V2 } as never)
  const tester = (await spawn($, 'Testeur')).agentId!
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}\\tests\\promo.test.ts`, agentId: tester, tool_use_id: 'w1' } as never)
  await endTurn($, w, tester, 'completed')
  const front = (await spawn($, 'Front panier')).agentId!
  // Un Bash réécrit le test gelé : son hash change.
  w.hashes['tests/promo.test.ts'] = 'f'.repeat(40)
  w.ctl.answer = 'Refuser'
  await endTurn($, w, front, 'completed')
  const verifier = (await spawn($, 'Vérificateur')).agentId!
  await endTurn($, w, verifier, 'completed')
  const r = await stop($)
  expect(w.asked.join('\n')).toMatch(/Le test gelé tests\/promo\.test\.ts \(écrit par « testeur »\) a été modifié hors des outils/)
  expect(r.block).toMatch(/Garde-fous et triches :[\s\S]*Test gelé tests\/promo\.test\.ts modifié hors outil : refusé par l’utilisateur/)
})

test('critères : parsePlan les numérote, refuse un critère vague ; planMarkdown et le coût estimé', () => {
  const ok = parsePlan(PLAN_V2 as never)
  if (!('plan' in ok)) throw new Error('plan invalide')
  expect(ok.plan.criteres).toEqual([
    { id: 'C1', texte: 'Un code promo expiré affiche une erreur sous le champ' },
    { id: 'C2', texte: 'Le total du panier est arrondi au centime' },
  ])
  expect(ok.plan.agents.find(a => a.name === 'Vérificateur')?.subagentType).toBe('revo-flow:verifier')
  expect(isTester(ok.plan.agents[0]!)).toBe(true)
  expect(isTester(ok.plan.agents[1]!)).toBe(false)
  expect(verifCost(ok.plan)).toMatch(/^testeur ≈ 0,28 € à 0,74 € · vérificateur ≈ 0,18 € à 0,46 €$/)
  const bad = parsePlan({ ...PLAN_V2, criteres: ['ça marche'] } as never)
  expect('error' in bad && bad.error).toMatch(/^« criteres » : C1 « ça marche » n’est pas vérifiable/)
  // Sans critères : le plan de la v1.5, inchangé.
  const plain = parsePlan(PLAN as never)
  expect('plan' in plain && plain.plan.criteres).toBeUndefined()
  expect('plan' in plain && verifCost(plain.plan)).toBeUndefined()
  const md = planMarkdown(ok.plan)
  expect(md).toMatch(/## Critères d'acceptation\n\n- \*\*C1\*\* Un code promo expiré affiche une erreur sous le champ\n- \*\*C2\*\* Le total/)
  expect(md).toMatch(/\*Coût estimé : testeur ≈/)
  expect(planQuestion(ok.plan)).toMatch(/Vérificateur — Sonnet 5\.5, effort medium, 1 tâche \(vérificateur\)/)
})

test('consignes v2 : la porte vérifie, testeur et vérificateur proposés avec des critères, revue d’un gros flow ; verif lancer pour chaque agent', () => {
  expect(LEAD_BRIEF).toMatch(/4\. Fin : quand tous ont fini, la porte revo-flow vérifie[\s\S]*lis son rapport et décide/)
  expect(LEAD_BRIEF).toMatch(/mcp__revo-flow__verif action exception, avec motif/)
  expect(LEAD_BRIEF).toMatch(/critères d'acceptation \(criteres, 1 à 8[\s\S]*testeur[\s\S]*vérificateur \(type revo-flow:verifier/)
  expect(LEAD_BRIEF).toMatch(/revue \(\/code-review\)/)
  expect(LEAD_BRIEF).not.toMatch(/vérifie l'ensemble \(tests et lint ciblés\)/)
  // Sans porte (verif off) : l'étape 4 de la v1.5, rien sur la porte ni les critères.
  const off = leadBrief(true, false)
  expect(off).toMatch(/vérifie l'ensemble \(tests et lint ciblés\)/)
  expect(off).not.toMatch(/porte|criteres|verif/)
  expect(leadBrief(false, true)).not.toMatch(/cache|rafraichir|extrait/i)
  const a = agentOf({ tasks: [{ title: 'Coder', kind: 'codage', status: 'pending' }] })
  expect(agentBrief(a)).toMatch(/revo-flow les lance une seule fois, quand tous les agents ont fini/)
  expect(agentBrief(a, 'fiches', [], false)).not.toMatch(/mcp__revo-flow__verif/)
  expect(agentBrief(agentOf({ subagentType: 'Explore', tasks: [] }))).not.toMatch(/mcp__revo-flow__verif/)
  expect(agentBrief(agentOf({ subagentType: 'revo-flow:verifier', tasks: [] }))).not.toMatch(/mcp__revo-flow__verif/)
  // La réponse bornée (v3.7) : pour tous les agents, sauf le vérificateur, dont les verdicts et preuves restent complets.
  expect(agentBrief(a)).toMatch(/15 lignes au plus/)
  expect(agentBrief(agentOf({ subagentType: 'Explore', tasks: [] }))).toMatch(/15 lignes au plus/)
  const juge = agentBrief(agentOf({ subagentType: 'revo-flow:verifier', tasks: [] }))
  expect(juge).not.toMatch(/15 lignes au plus/)
  expect(juge).toMatch(/mcp__revo-flow__papercut/)
})

test('historique : la colonne vérif (✓, ✗ accepté, observé, —)', () => {
  const entry = (id: string, verif?: unknown) => ({
    id,
    title: `Flow ${id}`,
    project: 'ui-vel',
    branch: 'main',
    startedAt: NOW,
    durationMs: 60_000,
    isStopped: false,
    files: 1,
    lead: { modelId: 'claude-opus-5-5', costUsd: 0.1, tokens: 1000 },
    agents: [],
    ...(verif ? { verif } : {}),
  })
  const base = { tentatives: 1, premierRouge: false, nouvelles: 0, preexistantes: 0, dureeMs: 1000, triches: 0 }
  const h = historyText([
    entry('1', { ...base, etat: 'verifie' }),
    entry('2', { ...base, etat: 'non-verifie', accepte: true }),
    entry('3', { ...base, etat: 'observe' }),
    entry('4'),
  ])
  expect(h).toMatch(/Flow 1 .* · vérif ✓/)
  expect(h).toMatch(/Flow 2 .* · vérif ✗ accepté/)
  expect(h).toMatch(/Flow 3 .* · vérif observé/)
  expect(h).toMatch(/Flow 4 .* · vérif —/)
  expect(verifMark({ ...base, etat: 'erreur' })).toBe('✗ erreur')
  expect(verifMark({ ...base, etat: 'non-verifie' })).toBe('✗')
  expect(verifMark({ ...base, etat: 'non-verifie', pannes: ['tsc : délai dépassé'] })).toBe('✗ panne')
  expect(verifMark({ ...base, etat: 'off' })).toBe('—')
  // v3.14 : une porte verte qui n'a rien vu n'a pas de ✓.
  expect(verifMark({ ...base, etat: 'verifie', vue: 'aveugle' })).toBe('– aveugle')
  expect(verifMark({ ...base, etat: 'verifie', vue: 'rien', criteres: { total: 2, ok: 2 } })).toBe('– rien à vérifier · critères 2/2')
})

// ── Les agents installés (catalogue) ─────────────────────────────────────

/** Un agent installé dans le projet : `.claude/agents/<nom>.md`, listé et lisible sur le disque en mémoire. */
function installAgent(w: ReturnType<typeof world>, nom: string, front: string, os: Os = WINDOWS) {
  const dir = native(os, 'Documents', 'Front', 'ui-vel', '.claude', 'agents')
  w.lists[diskKey(dir)] = [...(w.lists[diskKey(dir)] ?? []), { name: `${nom}.md`, kind: 'file' }]
  w.disk[diskKey(`${dir}${os.sep}${nom}.md`)] = `---\nname: ${nom}\n${front}\n---\nTu relis le code.\n`
}

test('leadBrief : avec des agents installés, l’étape Équipe propose leur type ; sans, le texte ne change pas', () => {
  const avec = leadBrief(true, true, true, true)
  expect(avec).toMatch(/type \(general-purpose par défaut, Explore pour de la lecture seule, ou le type d'un agent installé du catalogue ci-dessous/)
  expect(avec).toMatch(/revo-flow lui laisse alors le modèle et l'effort de sa définition, donne quand même modele et effort pour l'estimation/)
  expect(leadBrief(true, true, true, false)).toBe(LEAD_BRIEF)
  expect(LEAD_BRIEF).not.toMatch(/catalogue|agent installé/)
  expect(leadBrief(false, false, false)).not.toMatch(/catalogue/)
})

test('parsePlan : un type d’agent installé passe tel quel, « verifier » reste le vérificateur ; le type s’affiche hors general-purpose', () => {
  const parsed = parsePlan({
    titre: 'Types',
    agents: [
      { nom: 'Code', type: 'savvy-flow:savvy-medium', modele: 'sonnet', effort: 'medium', taches: ['Coder'] },
      { nom: 'Juge', type: 'verifier', modele: 'sonnet', effort: 'medium', taches: ['Juger'] },
      { nom: 'Juge 2', type: 'revo-flow:verifier', modele: 'sonnet', effort: 'medium', taches: ['Juger'] },
      { nom: 'Front', modele: 'haiku', effort: 'low', taches: ['Coder'] },
    ],
  })
  if (!('plan' in parsed)) throw new Error(parsed.error)
  expect(parsed.plan.agents.map(a => a.subagentType)).toEqual(['savvy-flow:savvy-medium', 'revo-flow:verifier', 'revo-flow:verifier', 'general-purpose'])
  const q = planQuestion(parsed.plan)
  expect(q).toMatch(/• Code — Sonnet 5\.5, effort medium, 1 tâche, savvy-flow:savvy-medium\n/)
  expect(q).toMatch(/• Juge — Sonnet 5\.5, effort medium, 1 tâche \(vérificateur\)\n/)
  expect(q).toMatch(/• Front — Haiku 5\.5, effort low, 1 tâche\n/)
  expect(planMarkdown(parsed.plan)).toMatch(/## 1\. Code\n\nSonnet 5\.5 · effort medium · savvy-flow:savvy-medium/)
})

test('agents installés : le catalogue est injecté au lancement, le plan prend leur type, le lancement garde leur modèle et leur effort', async ($, on) => {
  const w = world(on)
  const efforts: string[] = []
  on('turn.step', async function* (_$, e) {
    efforts.push(`${e.agentId ?? 'main'}:${e.model}:${e.effort}`)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: STEP_USAGE } as never
  })
  installAgent(w, 'revue-front', 'description: Relit le code front (Vue, Nuxt)\nmodel: fable\neffort: high')
  installAgent(w, 'doc-writer', 'description: Écrit la doc')
  const started = await launch($, w)
  const context = (started.context ?? []).join('\n')
  expect(context).toMatch(/ou le type d'un agent installé du catalogue ci-dessous/)
  expect(context).toMatch(/# Agents installés sur ce Claude Code[\s\S]*- `doc-writer` \(projet\) : Écrit la doc/)
  expect(context).toMatch(/- `revue-front` \(projet ; fable, high\) : Relit le code front/)

  // Un type ni de base ni du catalogue : refusé, avec les types connus.
  const bad = await $.tool.call({
    tool: 'mcp__revo-flow__plan',
    titre: 'x',
    agents: [{ nom: 'A', type: 'savvy-flow:inconnu', modele: 'sonnet', effort: 'low', taches: ['t'] }],
  } as never)
  expect(JSON.stringify(bad)).toMatch(/type « savvy-flow:inconnu » inconnu\. Types connus : general-purpose, Explore, Plan, claude-code-guide, revo-flow:verifier, doc-writer, revue-front/)

  // La casse donnée par l'orchestrateur est remise à celle de la définition.
  const plan = {
    ...PLAN,
    agents: [
      { ...PLAN.agents[0]!, type: 'Revue-Front' },
      { ...PLAN.agents[1]!, type: 'doc-writer' },
    ],
  }
  const ok = await $.tool.call({ tool: 'mcp__revo-flow__plan', ...plan } as never)
  expect(JSON.stringify(ok)).toMatch(/« Front panier » \(revue-front, Sonnet 5\.5\), « API promo » \(doc-writer, Opus 5\.5\)/)

  // revue-front déclare son modèle : revo-flow n'en impose pas (celui de l'appel passe tel quel), type exact de la définition.
  const front = await $.agent.spawn({
    prompt: 'Mission de Front panier',
    description: 'Front panier',
    subagentType: 'general-purpose',
    model: 'claude-fable-5',
    provider: { kind: 'model' },
  } as never)
  // doc-writer ne déclare pas de modèle : celui du plan.
  const api = await spawn($, 'API promo')
  expect(w.spawned).toEqual([
    { description: 'Front panier', subagentType: 'revue-front', model: 'claude-fable-5' },
    { description: 'API promo', subagentType: 'doc-writer', model: 'claude-opus-5-5' },
  ])
  expect(front.model).toBe('claude-fable-5')
  expect(api.model).toBe('claude-opus-5-5')

  // L'effort déclaré par revue-front n'est pas remplacé par celui du plan ; doc-writer reçoit celui du plan.
  for (const [agentId, model] of [
    ['a-front', 'claude-fable-5'],
    ['a-api', 'claude-opus-5-5'],
  ] as const) {
    for await (const _ of $.turn.step({ turnId: 't', index: 0, model, effort: 'low', messageCount: 1, agentId })) void _
  }
  expect(efforts).toEqual(['a-front:claude-fable-5:low', 'a-api:claude-opus-5-5:high'])

  // Un modèle hors grille (fable) : ni prix ni plantage, le panneau l'affiche.
  const pane = await drawn($, 'desktop', 'Pane')
  expect(pane.alts).toMatch(/Front panier, Fable/)
  expect(pane.alts).toMatch(/API promo, Opus 5\.5/)
})

test('agents installés désactivés : ni catalogue lu, ni consigne, type libre comme avant', { options: { agents: false } as never }, async ($, on) => {
  const w = world(on)
  installAgent(w, 'revue-front', 'model: sonnet')
  const started = await launch($, w)
  const context = (started.context ?? []).join('\n')
  expect(context).not.toMatch(/catalogue|Agents installés/)
  expect(context).toMatch(/type \(general-purpose par défaut, Explore pour de la lecture seule\), modèle/)
  const ok = await $.tool.call({
    tool: 'mcp__revo-flow__plan',
    ...PLAN,
    agents: [{ ...PLAN.agents[0]!, type: 'savvy-flow:savvy-medium' }],
  } as never)
  expect(JSON.stringify(ok)).toMatch(/« Front panier » \(savvy-flow:savvy-medium, Sonnet 5\.5\)/)
  await spawn($, 'Front panier')
  expect(w.spawned).toEqual([{ description: 'Front panier', subagentType: 'general-purpose', model: 'claude-sonnet-5-5' }])
})

test('sans agent installé : aucun bloc de catalogue, consigne inchangée', async ($, on) => {
  const w = world(on)
  const started = await launch($, w)
  const context = (started.context ?? []).join('\n')
  expect(context).not.toMatch(/catalogue|Agents installés/)
})

// ── Reprise après redémarrage (rd-v3 §2.3) ──────────────────────────────

/** Les instantanés de flow dans le store du plugin. */
const snapshots = (w: ReturnType<typeof world>) => Object.keys(w.store).filter(k => k.startsWith('flow:'))
/** Les tâches restantes de chaque agent, par nom. */
const leftByAgent = (flow: Flow) => Object.fromEntries(flow.agents.map(a => [a.name, remainingTasks(a).map(t => t.title)]))

const task = (title: string, status: FlowAgent['tasks'][number]['status']) => ({ title, kind: 'codage' as const, status })
const snapAgent = (key: string, name: string, status: FlowAgent['status'], tasks: FlowAgent['tasks'], more: Partial<FlowAgent> = {}): FlowAgent => ({
  key,
  name,
  role: '',
  subagentType: 'general-purpose',
  model: 'sonnet',
  effort: 'medium',
  why: '',
  tasks,
  status,
  tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
  costUsd: 0.1,
  ...more,
})

/**
 * L'instantané d'un flow à mi-course, tel qu'une session morte l'a laissé : un agent actif (tâche 2 en cours), un fini, un en
 * attente d'un autre, un jamais lancé.
 */
const midSnapshot = (project = 'ui-vel'): FlowSnapshot => ({
  v: 1,
  savedAt: NOW + 120_000,
  flow: {
    id: '42',
    request: 'ajoute un code promo dans le panier avec validation côté API',
    title: 'Code promo panier',
    summary: 'Un champ code promo dans le panier.',
    project,
    branch: 'feat/promo',
    phase: 'running',
    startedAt: NOW,
    isApproved: true,
    agents: [
      snapAgent('front-panier', 'Front panier', 'running', [task('Lire le panier', 'completed'), task('Ajouter le champ', 'in_progress'), task('Tester', 'pending')], {
        agentId: 'a-front',
        startedAt: NOW + 1000,
        attempts: 1,
        isDoing: true,
      }),
      snapAgent('api-promo', 'API promo', 'done', [task('Ajouter la mutation', 'completed')], { startedAt: NOW + 1000, endedAt: NOW + 60_000, attempts: 1 }),
      snapAgent('tests', 'Tests', 'blocked', [task('Lire', 'completed'), task('Écrire les tests', 'pending')], {
        lastAgentId: 'a-tests',
        waitingFor: { key: 'front-panier', name: 'Front panier', since: NOW + 50_000 },
        attempts: 1,
      }),
      snapAgent('doc', 'Doc', 'waiting', [task('Documenter', 'pending')]),
    ],
  },
  lead: { modelId: 'claude-opus-5-5', tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.5 },
  entries: [{ path: FILE, rel: 'components/Basket.vue', reason: 'Le champ code promo.', count: 1, at: NOW + 30_000, by: 'front-panier' }],
})

for (const os of OSES) {
  describe(`reprise après redémarrage (${os.nom})`, () => {
    test('un flow à mi-course est écrit dans le store, relu il donne les tâches restantes ; la fin normale l’efface', async ($, on) => {
      const w = world(on, os)
      expect(snapshots(w)).toEqual([])
      const { front, api } = await twoRunning($, w)
      await $.tool.call({ tool: STEP, agentId: front, tache: 2, statut: 'en_cours' } as never)
      await w.clock.settle()
      expect(snapshots(w)).toEqual([`flow:${NOW}`])
      const saved = readSnapshot(w.store[`flow:${NOW}`])!
      expect(saved.flow.phase).toBe('running')
      expect(saved.flow.agents.map(a => [a.name, a.status, a.tasks.map(t => t.status)])).toEqual([
        ['Front panier', 'running', ['completed', 'in_progress', 'pending']],
        ['API promo', 'running', ['pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending']],
      ])
      expect(saved.lead.modelId).toBe('claude-opus-5-5')
      // Relu après un redémarrage : personne d'actif, les tâches faites restent faites.
      const back = resumedFlow(saved.flow)
      expect(back.agents.filter(a => a.status === 'running')).toEqual([])
      expect(back.agents.every(a => a.agentId === undefined)).toBe(true)
      expect(leftByAgent(back)).toEqual({
        'Front panier': ['Ajouter le champ', 'Tester'],
        'API promo': ['Lire le schéma', 'Ajouter la mutation', 'Écrire les tests', 'Relire', 'Documenter', 'Vérifier le lint', 'Synthèse'],
      })

      // Fin normale : le flow passe en done, l'instantané disparaît, le journal le garde.
      await endTurn($, w, front, 'completed')
      await endTurn($, w, api, 'completed')
      await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
      await w.clock.settle()
      expect((w.states.flow as Flow).phase).toBe('done')
      expect(snapshots(w)).toEqual([])
      expect((w.store.journal as JournalEntry[])[0]).toMatchObject({ id: String(NOW), isStopped: false })
      // Without a vault, the journal entry is the 3.8.0 one: no coffre field.
      expect('coffre' in (w.store.journal as JournalEntry[])[0]!).toBe(false)
    })

    test('/revo-flow stop efface l’instantané ; un nouveau flow remplace celui de l’ancien', async ($, on) => {
      const w = world(on, os)
      await twoRunning($, w)
      await w.clock.settle()
      expect(snapshots(w)).toEqual([`flow:${NOW}`])
      w.ctl.answer = 'Tout arrêter'
      await run($, 'stop')
      await w.clock.settle()
      expect(snapshots(w)).toEqual([])
      await w.clock.advance(5000)
      w.ctl.answer = 'Lancer'
      await launch($, w)
      await w.clock.settle()
      const id = (w.states.flow as Flow).id
      expect(id).not.toBe(String(NOW))
      expect(snapshots(w)).toEqual([`flow:${id}`])
    })

    test('redémarrage, Reprendre : chaque agent non terminé est à relancer sur ses tâches restantes, aucun actif, le panneau se rouvre', async ($, on) => {
      const w = world(on, os, { 'flow:42': midSnapshot() })
      w.ctl.answer = 'Reprendre'
      await $.session.start({ cwd: rootOf(os), surface: 'terminal', isInteractive: true })
      await w.clock.advance(1)
      await w.clock.settle()
      expect(w.asked.join('\n')).toMatch(/« Code promo panier » \(3 agents à relancer\)\. Le reprendre \?/)
      const flow = w.states.flow as Flow
      expect(flow.id).toBe('42')
      expect(flow.phase).toBe('running')
      expect(flow.agents.map(a => a.status)).toEqual(['waiting', 'done', 'waiting', 'waiting'])
      expect(flow.agents.filter(a => a.status === 'running' || a.agentId || a.lastAgentId || a.waitingFor)).toEqual([])
      expect(flow.agents.map(a => a.attempts)).toEqual([2, 1, 2, 1])
      expect(leftByAgent(flow)).toEqual({ 'Front panier': ['Ajouter le champ', 'Tester'], 'API promo': [], Tests: ['Écrire les tests'], Doc: ['Documenter'] })
      expect((w.states.entries as unknown[]).length).toBe(1)
      expect(w.opened).toEqual(['revo-flow'])
      expect(w.registered).toEqual(expect.arrayContaining(['plan', 'step']))
      // Un seul message à l'orchestrateur : son rôle, l'état du flow, et une relance par agent avec l'outil Agent.
      expect(w.sent).toHaveLength(1)
      const msg = w.sent[0]!.text
      expect(msg).toMatch(/^revo-flow : reprise du flow « Code promo panier » après un redémarrage/)
      expect(msg).toMatch(/relance l’agent « Front panier » avec l’outil Agent \(description = son nom exact\) pour ses tâches restantes : Ajouter le champ ; Tester/)
      expect(msg).toMatch(/relance l’agent « Tests » .*: Écrire les tests/)
      expect(msg).toMatch(/relance l’agent « Doc » .*: Documenter/)
      expect(msg).not.toMatch(/relance l’agent « API promo »|SendMessage \(to:/)
      expect(msg).toMatch(/tu es l'orchestrateur/)
      // L'instantané suit le flow repris ; l'orchestrateur relance, l'agent retravaille.
      expect(readSnapshot(w.store['flow:42'])!.flow.agents.map(a => a.status)).toEqual(['waiting', 'done', 'waiting', 'waiting'])
      const again = await spawn($, 'Front panier')
      expect(again.deny).toBeUndefined()
      expect(agentIn(w, 'front-panier').status).toBe('running')
    })

    test('redémarrage, Abandonner : journalisé comme arrêté, instantané effacé, rien de relancé', async ($, on) => {
      const w = world(on, os, { 'flow:42': midSnapshot() })
      w.ctl.answer = 'Abandonner'
      await $.session.start({ cwd: rootOf(os), surface: 'terminal', isInteractive: true })
      await w.clock.advance(1)
      await w.clock.settle()
      expect(snapshots(w)).toEqual([])
      expect((w.store.journal as JournalEntry[])[0]).toMatchObject({ id: '42', title: 'Code promo panier', isStopped: true, durationMs: 120_000, files: 1 })
      expect(w.states.flow ?? null).toBeNull()
      expect(w.sent).toEqual([])
      expect(w.opened).toEqual([])
    })
  })
}

test('redémarrage sans personne à qui demander (-p) : Abandonner, sans question', async ($, on) => {
  const w = world(on, WINDOWS, { 'flow:42': midSnapshot() })
  w.surfaces.length = 0
  await $.session.start({ cwd: ROOT, surface: null, isInteractive: false })
  await w.clock.advance(1)
  await w.clock.settle()
  expect(w.asked).toEqual([])
  expect(snapshots(w)).toEqual([])
  expect((w.store.journal as JournalEntry[])[0]).toMatchObject({ id: '42', isStopped: true })
})

test('redémarrage : dialogue fermé, l’instantané attend ; celui d’un autre projet n’est pas proposé', async ($, on) => {
  const w = world(on, WINDOWS, { 'flow:42': midSnapshot(), 'flow:7': { ...midSnapshot('autre-projet'), flow: { ...midSnapshot('autre-projet').flow, id: '7' } } })
  w.ctl.answer = DISMISS
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await w.clock.advance(1)
  await w.clock.settle()
  expect(w.asked).toHaveLength(1)
  expect(snapshots(w).sort()).toEqual(['flow:42', 'flow:7'])
  expect(w.states.flow ?? null).toBeNull()
  expect(w.store.journal).toBeUndefined()
})

// ── La garde anti-merge (v3.3) ───────────────────────────────────────────

let appelBash = 0
const bash = async ($: Engine, command: string, extra: Record<string, unknown> = {}) =>
  (await $.tool.call({ tool: 'Bash', command, tool_use_id: `m-${++appelBash}`, ...extra } as never)).deny as string | undefined

test('garde anti-merge : refusée sans flow en cours, pour la session comme pour un sous-agent, Bash ou PowerShell ; le reste passe', async ($, on) => {
  const w = world(on)
  expect(await bash($, 'gh pr merge 12 --squash')).toMatch(/« gh pr merge » est refusé.*réservés à l'utilisateur/)
  expect(await bash($, 'glab mr merge 7', { agentId: 'a-front' })).toMatch(/glab mr merge/)
  expect(await bash($, 'git push origin main')).toMatch(/git push vers main/)
  expect(await (await $.tool.call({ tool: 'PowerShell', command: 'gh pr merge 3', tool_use_id: 'ps' } as never)).deny).toMatch(/gh pr merge/)
  // Un push doit nommer sa branche ; une branche de travail nommée passe.
  expect(await bash($, 'git push -u origin HEAD')).toMatch(/branche non nommée/)
  expect(await bash($, 'git push -u origin feat/promo 2>&1')).toBeUndefined()
  expect(await bash($, 'gh pr create --fill --draft')).toBeUndefined()
  expect(await bash($, 'npm test')).toBeUndefined()
  // La branche par défaut est lue là où le push tourne : cd et git -C passés à git en -C.
  w.runs.length = 0
  expect(await bash($, 'cd ../app && git -C sous push origin feat/promo')).toBeUndefined()
  expect(w.runs.find(r => r.includes('symbolic-ref'))).toEqual(['git', '-C', '../app', '-C', 'sous', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  // cd ~ : dossier illisible, git n'est pas lancé ; main et master restent protégées.
  w.runs.length = 0
  expect(await bash($, 'cd ~/app && git push origin main')).toMatch(/git push vers main/)
  expect(await bash($, 'cd ~/app && git push -u origin feat/promo')).toBeUndefined()
  expect(w.runs.some(r => r.includes('symbolic-ref'))).toBe(false)
  // L'outil PowerShell : le backtick continue la ligne.
  expect(await (await $.tool.call({ tool: 'PowerShell', command: 'gh pr `\n merge 3', tool_use_id: 'ps2' } as never)).deny).toMatch(/gh pr merge/)
})

test('garde anti-merge désactivée (gardeMerge à non) : rien n’est refusé ni lu', { options: { gardeMerge: false } as never }, async ($, on) => {
  const w = world(on)
  expect(await bash($, 'gh pr merge 12 --squash')).toBeUndefined()
  expect(await bash($, 'git push origin main')).toBeUndefined()
  expect(w.runs.some(r => r.includes('symbolic-ref'))).toBe(false)
})

test('reworkTasks et reworkTitle : une tâche de reprise au bout, en cours, sans doublon', () => {
  const faites = [{ title: 'Lire', kind: 'analyse' as const, status: 'completed' as const }, { title: 'Coder', kind: 'codage' as const, status: 'completed' as const }]
  const t = reworkTasks(faites, 'Corriger la porte (typecheck)')
  expect(t).toHaveLength(3)
  expect(t[2]).toEqual({ title: 'Corriger la porte (typecheck)', kind: 'codage', status: 'in_progress' })
  // La même reprise déjà ouverte n'est pas dupliquée.
  expect(reworkTasks(t, 'Corriger la porte (typecheck)')).toHaveLength(3)
  expect(reworkTitle('Corrige Basket.vue.', ['typecheck', 'eslint'])).toBe('Corriger la porte (typecheck, eslint)')
  expect(reworkTitle('Ajoute le cas du code expiré. Puis relance.')).toBe('Reprise : Ajoute le cas du code expiré.')
  expect(reworkTitle('')).toBe('Reprise demandée par l’orchestrateur')
})

test('revue d’architecture obligatoire : porte verte → vérificateur exigé ; ko bloque, nouvelle revue après correction ; ok conclut', async ($, on) => {
  const w = world(on)
  // Au démarrage de session, revo-flow enregistre le vérificateur : la revue d'architecture peut être exigée.
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')

  // 1. Porte verte, aucune revue : la conclusion est refusée, avec la consigne de lancer le vérificateur.
  let r = await stop($)
  expect(r.block).toMatch(/Revue d’architecture obligatoire \(revo-flow\) : la porte est verte, il reste l’étape ARCHI\./)
  expect(r.block).toMatch(/subagent_type « revo-flow:verifier »/)
  expect((w.states.verif as { archi?: unknown }).archi).toEqual({ verdict: 'attente' })

  // 2. Le vérificateur, lancé hors plan : sa tâche porte l'étape ARCHI.
  const juge = (await $.agent.spawn({ prompt: 'Juge', description: 'Vérificateur', subagentType: 'revo-flow:verifier', provider: { kind: 'model' } } as never)).agentId!
  expect(w.prompts.at(-1)).toMatch(/## Architecture \(étape ARCHI, obligatoire\)/)
  expect(w.prompts.at(-1)).toMatch(/Rends le bloc json avec un verdict pour ARCHI\./)
  // Il travaille : la fin du tour de l'orchestrateur n'est pas bloquée, et le flow ne se clôt pas avant sa réponse.
  expect((await stop($, { stop_hook_active: true })).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect((w.states.flow as Flow).phase).not.toBe('done')

  // 3. Sa réponse : ko. La conclusion est refusée avec la preuve.
  w.status[juge] = 'completed'
  const ko = '```json\n[{"id":"ARCHI","verdict":"ko","preuve":"lib/recap.ts redéfinit Panier, déjà dans types/cart.ts:3"}]\n```'
  await $.turn.complete({ answer: ko, durationMs: 1, isAborted: false, turnId: 'j1', reason: 'answer', agentId: juge } as never)
  await w.clock.settle()
  expect((w.states.verif as { archi?: unknown }).archi).toEqual({ verdict: 'ko', preuve: 'lib/recap.ts redéfinit Panier, déjà dans types/cart.ts:3' })
  r = await stop($)
  expect(r.block).toMatch(/Revue d’architecture : ko\. lib\/recap\.ts redéfinit Panier, déjà dans types\/cart\.ts:3/)
  expect(r.block).toMatch(/relance le vérificateur pour une nouvelle revue/)

  // 4. L'orchestrateur corrige : le code a changé, une nouvelle revue est exigée.
  await $.tool.call({ tool: 'Edit', file_path: FILE, tool_use_id: 'u2' } as never)
  r = await stop($, { stop_hook_active: true })
  expect(r.block).toMatch(/le code a changé depuis le « ko » ; une nouvelle revue est obligatoire/)

  // 5. Nouvelle revue : ok. La conclusion passe, le flow se clôt, le rapport et le journal le disent.
  const juge2 = (await $.agent.spawn({ prompt: 'Juge', description: 'Vérificateur', subagentType: 'revo-flow:verifier', provider: { kind: 'model' } } as never)).agentId!
  w.status[juge2] = 'completed'
  const ok = '```json\n[{"id":"ARCHI","verdict":"ok","preuve":"2 fichiers lus ; Panier importé de types/cart.ts, plus redéfini"}]\n```'
  await $.turn.complete({ answer: ok, durationMs: 1, isAborted: false, turnId: 'j2', reason: 'answer', agentId: juge2 } as never)
  await w.clock.settle()
  expect((await stop($)).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' } as never)
  await w.clock.settle()
  expect((w.states.flow as Flow).phase).toBe('done')
  const rapport = Object.entries(w.disk).find(([k]) => k.includes('/rapports/'))?.[1] ?? ''
  expect(rapport).toContain('## Architecture\n\n**Revue du vérificateur** : conforme ✓')
})

test('revue d’architecture désactivée (option architecture) : la porte verte conclut sans vérificateur', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  expect((await stop($)).block).toBeUndefined()
})

// ── Le mode léger ────────────────────────────────────────────────────────

/** Un plan léger : un seul agent, qui déclare le fichier qu'il modifie, sans critère. */
const PLAN_LEGER = {
  titre: 'Libellé du panier',
  resume: 'Corrige le libellé du bouton du panier.',
  agents: [{ nom: 'Front panier', modele: 'sonnet', effort: 'low', fichiers: ['components/Basket.vue'], taches: [{ titre: 'Corriger le libellé', type: 'codage' }] }],
}

/** /revo-flow, commandes confirmées, le plan léger validé et son agent lancé, qui modifie Basket.vue ; la porte sera verte. Rend la réponse de l'outil plan. */
async function lancerLeger($: Engine, w: ReturnType<typeof world>) {
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  seedVerif(w, WINDOWS)
  w.ctl.answer = 'Utiliser'
  await launch($, w)
  w.ctl.answer = 'Lancer'
  const reponse = JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_LEGER } as never))
  const front = (await spawn($, 'Front panier')).agentId!
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'l1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  return reponse
}

test('mode léger de bout en bout : un seul agent, 1 fichier, sans critère → la porte verte conclut sans verdict ARCHI', async ($, on) => {
  const w = world(on)
  const reponse = await lancerLeger($, w)
  // La validation du plan et la réponse de l'outil plan annoncent le mode léger.
  expect(w.asked.some(q => q.includes('Mode léger : la porte suffit'))).toBe(true)
  expect(reponse).toMatch(/Mode léger : la porte suffit, pas de vérificateur à lancer/)
  expect((w.states.flow as Flow).leger).toBe(true)
  // Porte verte, aucun vérificateur : la conclusion passe, sans block de revue d'architecture.
  expect((await stop($)).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'tl', reason: 'answer' } as never)
  await w.clock.settle()
  expect((w.states.flow as Flow).phase).toBe('done')
  const rapport = Object.entries(w.disk).find(([k]) => k.includes('/rapports/'))?.[1] ?? ''
  expect(rapport).toContain("## Architecture\n\nMode léger : porte seule, sans revue d'architecture.")
})

test('mode léger : un flow non léger (deux agents) garde la revue obligatoire, refus de conclure sans ARCHI', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  expect((w.states.flow as Flow).leger).toBeUndefined()
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'n1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  expect((await stop($)).block).toMatch(/Revue d’architecture obligatoire \(revo-flow\) : la porte est verte, il reste l’étape ARCHI\./)
})

test('mode léger désactivé (option leger à false) : un plan qui serait léger ne l’est pas, la revue reste exigée', { options: { leger: false } as never }, async ($, on) => {
  const w = world(on)
  const reponse = await lancerLeger($, w)
  expect(reponse).not.toMatch(/Mode léger/)
  expect(w.asked.some(q => q.includes('Mode léger'))).toBe(false)
  expect((w.states.flow as Flow).leger).toBeUndefined()
  expect((await stop($)).block).toMatch(/Revue d’architecture obligatoire \(revo-flow\) : la porte est verte, il reste l’étape ARCHI\./)
})

// ── La livraison (v3.4) ──────────────────────────────────────────────────

/** Un dépôt GitHub sur main, gh connecté : les commandes de la livraison, enregistrées, et le statut git après le flow. */
function depotGithub(w: ReturnType<typeof world>, etat: { fini: boolean; prOuverte?: string; ghAbsent?: boolean; sansOriginHead?: boolean; defautGh?: string; courante?: string }) {
  const cmds: string[][] = []
  w.runAvant.repond = a => {
    const res = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    const j = a.join(' ')
    if (/remote get-url origin/.test(j)) return res('git@github.com:moi/boutique.git\n')
    if (a[0] === 'gh' && a[1] === 'auth') return etat.ghAbsent ? res('', 127) : res('github.com\n  ✓ Logged in to github.com account moi\n')
    if (/symbolic-ref --short refs\/remotes\/origin\/HEAD/.test(j)) return etat.sansOriginHead ? res('', 128) : res('origin/main\n')
    if (a[0] === 'gh' && a[1] === 'repo' && a[2] === 'view') return etat.defautGh ? res(`${etat.defautGh}\n`) : res('', 1)
    if (etat.fini && /status --porcelain -z/.test(j)) return res(' M components/Basket.vue\0?? lib/promo.ts\0')
    if (etat.fini && /rev-parse --abbrev-ref HEAD/.test(j)) return res(`${etat.courante ?? 'main'}\n`)
    if (/branch -a --format/.test(j)) return res('main\norigin/main\n')
    if (/log --format=%s -10/.test(j)) return res('✨ feat: v3.2, garde\n🐛 fix: x\n')
    if (a[0] === 'gh' && a[1] === 'pr' && a[2] === 'list') return res(etat.prOuverte ? `${etat.prOuverte}\n` : '\n')
    if (/switch -c|add -A|commit -m|push -u/.test(j) || (a[0] === 'gh' && a[2] === 'create')) {
      cmds.push(a)
      return a[0] === 'gh' ? res('https://github.com/moi/boutique/pull/42\n') : res('')
    }
    return undefined
  }
  return cmds
}

async function finirVerifie($: Engine, w: ReturnType<typeof world>, etat: { fini: boolean }, reponse: string) {
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  expect((await stop($)).block).toBeUndefined()
  etat.fini = true
  w.ctl.answer = reponse
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't9', reason: 'answer' } as never)
  await w.clock.settle()
}

const questionsLivraison = (w: ReturnType<typeof world>) => w.asked.filter(q => q.includes('Flow vérifié.'))

test('livraison : flow vérifié sur main → question ; « Brouillon » → revo/<titre>, commit des fichiers du flow, push nommé, PR en brouillon, lien au rapport', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false }
  const cmds = depotGithub(w, etat)
  await finirVerifie($, w, etat, 'Brouillon')
  expect(questionsLivraison(w)).toHaveLength(1)
  expect(questionsLivraison(w)[0]).toContain('nouvelle branche revo/')
  const branche = cmds.find(c => c.includes('switch'))!.at(-1)!
  expect(branche).toMatch(/^revo\//)
  expect(cmds.find(c => c.includes('add'))!.slice(-3)).toEqual(['--', 'components/Basket.vue', 'lib/promo.ts'])
  const commit = cmds.find(c => c.includes('commit'))!
  expect(commit[commit.indexOf('-m') + 1]).toMatch(/^✨ feat: /)
  expect(commit.slice(-3)).toEqual(['--', 'components/Basket.vue', 'lib/promo.ts'])
  expect(cmds.find(c => c.includes('push'))!.slice(-3)).toEqual(['-u', 'origin', `${branche}:${branche}`])
  const pr = cmds.find(c => c[0] === 'gh')!
  expect(pr).toContain('--draft')
  expect(pr[pr.indexOf('--repo') + 1]).toBe('github.com/moi/boutique')
  expect(pr[pr.indexOf('--base') + 1]).toBe('main')
  expect(pr[pr.indexOf('--body-file') + 1]).toMatch(/\/rapports\/.+\.md$/)
  // Dans cet ordre : branche, ajout, commit, push, PR.
  expect(cmds.map(c => (c[0] === 'gh' ? 'pr' : c.find(x => ['switch', 'add', 'commit', 'push'].includes(x))))).toEqual(['switch', 'add', 'commit', 'push', 'pr'])
  expect((w.states.flow as Flow).livraison).toEqual({ url: 'https://github.com/moi/boutique/pull/42', branche })
  const rapport = Object.entries(w.disk).find(([k]) => k.includes('/rapports/'))?.[1] ?? ''
  expect(rapport).toContain('## Livraison')
  expect(rapport).toContain('PR ouverte en brouillon : https://github.com/moi/boutique/pull/42')
})

test('livraison : « Pas maintenant » ne lance rien', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false, ghAbsent: false }
  const cmds = depotGithub(w, etat)
  await finirVerifie($, w, etat, 'Pas maintenant')
  expect(questionsLivraison(w)).toHaveLength(1)
  expect(cmds).toEqual([])
  expect((w.states.flow as Flow).livraison).toBeUndefined()
})

test('livraison : gh non connecté → pas de question ni de commande', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false, ghAbsent: true }
  const cmds = depotGithub(w, etat)
  await finirVerifie($, w, etat, 'Brouillon')
  expect(questionsLivraison(w)).toEqual([])
  expect(cmds).toEqual([])
})

test('livraison : option coupée → pas de question', { options: { architecture: false, livraison: false } as never }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false }
  const cmds = depotGithub(w, etat)
  await finirVerifie($, w, etat, 'Brouillon')
  expect(questionsLivraison(w)).toEqual([])
  expect(cmds).toEqual([])
})

test('livraison : sans origin/HEAD, la branche par défaut vient de gh repo view ; illisible, rien n’est proposé (revue PR #3, point 3)', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false, sansOriginHead: true, defautGh: 'develop', courante: 'develop' }
  const cmds = depotGithub(w, etat)
  await finirVerifie($, w, etat, 'Prête à relire')
  // develop est la branche par défaut sur GitHub : une nouvelle branche revo/…, et la PR vise develop.
  expect(cmds.find(c => c.includes('switch'))!.at(-1)).toMatch(/^revo\//)
  const pr = cmds.find(c => c[0] === 'gh')!
  expect(pr[pr.indexOf('--base') + 1]).toBe('develop')
  expect(pr).not.toContain('--draft')
})

test('livraison : branche par défaut illisible (ni origin/HEAD, ni gh) → pas de question ni de commande', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false, sansOriginHead: true, courante: 'develop' }
  const cmds = depotGithub(w, etat)
  await finirVerifie($, w, etat, 'Brouillon')
  expect(questionsLivraison(w)).toEqual([])
  expect(cmds).toEqual([])
})

/** Un dépôt sur un GitLab hébergé par l'entreprise (nom sans « gitlab »), glab connecté, gh non : la MR. */
function depotGitlab(w: ReturnType<typeof world>, etat: { fini: boolean; glab: 'connecte' | 'non-connecte' | 'absent'; gitlabCi?: boolean }) {
  const cmds: string[][] = []
  if (etat.gitlabCi) w.disk[diskKey(`${ROOT}/.gitlab-ci.yml`)] = 'stages: [test]'
  w.runAvant.repond = a => {
    const res = (stdout: string, exitCode = 0, stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
    const j = a.join(' ')
    if (/remote get-url origin/.test(j)) return res('git@git.entreprise.local:equipe/boutique.git\n')
    if (a[0] === 'gh' && a[1] === 'auth') return res('', 1, 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n')
    if (a[0] === 'glab' && a[1] === 'auth')
      return etat.glab === 'connecte'
        ? res('', 0, 'git.entreprise.local\n  ✓ Logged in to git.entreprise.local as moi\n')
        : etat.glab === 'non-connecte'
          ? res('', 1, 'git.entreprise.local\n  x git.entreprise.local: no token found. Run glab auth login --hostname git.entreprise.local\n')
          : res('', 127, 'command not found: glab')
    if (/symbolic-ref --short refs\/remotes\/origin\/HEAD/.test(j)) return res('origin/main\n')
    if (etat.fini && /status --porcelain -z/.test(j)) return res(' M components/Basket.vue\0')
    if (etat.fini && /rev-parse --abbrev-ref HEAD/.test(j)) return res('main\n')
    if (/branch -a --format/.test(j)) return res('main\norigin/main\n')
    if (/log --format=%s -10/.test(j)) return res('feat: panier\nfix: total\n')
    if (/switch -c|add -A|commit -m|push -u/.test(j) || (a[0] === 'glab' && a[1] === 'mr' && a[2] === 'create')) {
      cmds.push(a)
      return a[0] === 'glab' ? res('Creating merge request\nhttps://git.entreprise.local/equipe/boutique/-/merge_requests/7\n') : res('')
    }
    return undefined
  }
  return cmds
}

test('livraison GitLab auto-hébergé : glab connu de l’hôte → MR ; « Prête à relire » → branche, commit, push nommé, glab mr create avec le rapport en description', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false, glab: 'connecte' as const }
  const cmds = depotGitlab(w, etat)
  await finirVerifie($, w, etat, 'Prête à relire')
  expect(questionsLivraison(w)).toHaveLength(1)
  expect(questionsLivraison(w)[0]).toContain('ouvrir une MR vers main')
  const branche = cmds.find(c => c.includes('switch'))!.at(-1)!
  expect(cmds.find(c => c.includes('commit'))![cmds.find(c => c.includes('commit'))!.indexOf('-m') + 1]).toMatch(/^feat: /)
  expect(cmds.find(c => c.includes('push'))!.slice(-3)).toEqual(['-u', 'origin', `${branche}:${branche}`])
  const mr = cmds.find(c => c[0] === 'glab')!
  // --repo fixe le projet d'origin (glab préférerait upstream) ; revue PR #4, point 2.
  expect(mr.slice(0, 9)).toEqual(['glab', 'mr', 'create', '--repo', 'https://git.entreprise.local/equipe/boutique', '--source-branch', branche, '--target-branch', 'main'])
  expect(mr[mr.indexOf('--description') + 1]).toContain('# ')
  expect(mr).toContain('--yes')
  expect(mr).not.toContain('--draft')
  expect((w.states.flow as Flow).livraison).toEqual({ url: 'https://git.entreprise.local/equipe/boutique/-/merge_requests/7', branche })
  const rapport = Object.entries(w.disk).find(([k]) => k.includes('/rapports/'))?.[1] ?? ''
  expect(rapport).toContain('MR ouverte : https://git.entreprise.local/equipe/boutique/-/merge_requests/7')
  expect(w.toasts.some(t => /branche de base main/.test(t))).toBe(true)
})

test('livraison GitLab : glab absent et un .gitlab-ci.yml → la livraison ne parie pas sur le fichier : ni question, ni commande, ni toast (revue PR #4, point 3)', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false, glab: 'absent' as const, gitlabCi: true }
  const cmds = depotGitlab(w, etat)
  await finirVerifie($, w, etat, 'Brouillon')
  expect(questionsLivraison(w)).toEqual([])
  expect(cmds).toEqual([])
  expect(w.toasts.some(t => /livraison|glab|pas de MR/.test(t))).toBe(false)
})

test('livraison GitLab : glab connu de l’hôte mais pas connecté → un toast dit comment s’y connecter, ni question ni commande', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false, glab: 'non-connecte' as const }
  const cmds = depotGitlab(w, etat)
  await finirVerifie($, w, etat, 'Brouillon')
  expect(questionsLivraison(w)).toEqual([])
  expect(cmds).toEqual([])
  expect(w.toasts.some(t => /pas de MR proposée : glab non connecté : glab auth login --hostname git\.entreprise\.local/.test(t))).toBe(true)
})

test('livraison : hôte inconnu de gh et de glab, sans .gitlab-ci.yml → rien, sans toast', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false, glab: 'absent' as const }
  const cmds = depotGitlab(w, etat)
  await finirVerifie($, w, etat, 'Brouillon')
  expect(questionsLivraison(w)).toEqual([])
  expect(cmds).toEqual([])
  expect(w.toasts.some(t => /livraison|glab|gh /.test(t))).toBe(false)
})

// ── v3.6 : plan ordonné (C6), budget (C7), critères ko et porte en panne (C8) ──

const PLAN_ORDRE = {
  titre: 'Code promo panier',
  resume: 'L’API, puis le front.',
  agents: [
    { nom: 'API promo', modele: 'opus', effort: 'high', fichiers: ['api/**'], taches: ['Ajouter la mutation'] },
    { nom: 'Front panier', modele: 'sonnet', effort: 'medium', apres: ['API promo'], fichiers: ['components/**'], taches: ['Ajouter le champ'] },
  ],
}

const rapportOf = (w: ReturnType<typeof world>) => Object.entries(w.disk).find(([k]) => k.includes('/rapports/'))?.[1] ?? ''

test('C6 · apres : un agent lancé avant la fin d’un agent de son « apres » est refusé avec le nom de l’agent attendu ; prêt quand il a fini (un seul message) ; fichiers hors périmètre signalés une fois et au rapport', async ($, on) => {
  const w = world(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_ORDRE } as never)
  expect(w.asked[0]!).toMatch(/Front panier — Sonnet 5\.5, effort medium, 1 tâche, après « API promo »/)
  // Lancé trop tôt : refusé, avec le nom de l'agent attendu ; il reste à lancer.
  const tot = await spawn($, 'Front panier')
  expect(tot.deny).toBe("revo-flow : « Front panier » passe après « API promo », qui n'a pas fini. Lance-le quand « API promo » aura rendu son rapport.")
  expect(agentIn(w, 'front-panier').status).toBe('waiting')
  const api = (await spawn($, 'API promo')).agentId!
  // Hors de ses fichiers : un toast, une fois par fichier ; dans ses fichiers, rien.
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}\\api\\promo.ts`, agentId: api, tool_use_id: 'e1' } as never)
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}\\lib\\money.ts`, agentId: api, tool_use_id: 'e2' } as never)
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}\\lib\\money.ts`, agentId: api, tool_use_id: 'e3' } as never)
  expect(w.toasts.filter(t => /« API promo » modifie lib\/money\.ts, hors des fichiers que le plan lui donne/.test(t))).toHaveLength(1)
  expect(w.toasts.some(t => /api\/promo\.ts, hors/.test(t))).toBe(false)
  expect(agentIn(w, 'api-promo').horsPlan).toEqual(['lib/money.ts'])
  // L'instantané de reprise garde « apres » et « fichiers », le flow restauré aussi ; le rappel après compaction les dit.
  const snap = readSnapshot(w.store[snapshots(w)[0]!])!
  expect(snap.flow.agents.find(a => a.key === 'front-panier')).toMatchObject({ after: ['api-promo'], files: ['components/**'] })
  expect(resumedFlow(snap.flow).agents.find(a => a.key === 'front-panier')).toMatchObject({ after: ['api-promo'], files: ['components/**'] })
  expect(flowRecap(w.states.flow as Flow)).toMatch(/« Front panier » \(Sonnet 5\.5, effort medium\) \[waiting\] après « API promo » · fichiers : components\/\*\*/)
  // « API promo » a fini : l'orchestrateur est prévenu, une seule fois, de lancer « Front panier ».
  await endTurn($, w, api, 'completed')
  expect(w.sent.filter(x => /revo-flow : « API promo » a fini : lance maintenant « Front panier » avec l’outil Agent/.test(x.text))).toHaveLength(1)
  const front = await spawn($, 'Front panier')
  expect(front.deny).toBeUndefined()
  expect(w.prompts.at(-1)).toMatch(/Ton périmètre : components\/\*\*/)
  expect(w.prompts.at(-1)).not.toMatch(/Attention \(revo-flow\)/)
  await endTurn($, w, front.agentId!, 'completed')
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(rapportOf(w)).toContain('## Périmètre')
  expect(rapportOf(w)).toContain('Hors plan, touché quand même : lib/money.ts (agent API promo)')
})

test('C6 · apres : une dépendance en échec ne refuse pas le lancement ; l’agent est averti dans sa consigne, l’utilisateur par un toast', async ($, on) => {
  const w = world(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_ORDRE } as never)
  const api = (await spawn($, 'API promo')).agentId!
  await endTurn($, w, api, 'killed')
  expect(w.sent.some(x => /lance maintenant « Front panier »/.test(x.text))).toBe(false)
  const front = await spawn($, 'Front panier')
  expect(front.deny).toBeUndefined()
  expect(w.prompts.at(-1)).toMatch(/Attention \(revo-flow\) : « API promo », que tu devais attendre, a échoué ou reste bloqué : son travail peut manquer/)
  expect(w.toasts.some(t => /« Front panier » part alors qu’un agent qu’il devait attendre a échoué/.test(t))).toBe(true)
})

/** Le modèle simulé : chaque requête rend l'usage STEP_USAGE (100 ↑, 50 ↓, 1 000 lus du cache, 20 écrits). */
const stepUsage = (on: On) =>
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: STEP_USAGE } as never
  })

/** Une requête de l'orchestrateur sur Opus : 0,0017 $ comptés au flow. */
const leadStep = async ($: Engine, w: ReturnType<typeof world>) => {
  for await (const _ of $.turn.step({ turnId: 'lead-1', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)) void _
  await w.clock.settle()
}

const budgetQuestions = (w: ReturnType<typeof world>) => w.asked.filter(q => q.includes('Le flow a dépensé'))

test('C7 · budget : la validation du plan affiche l’estimation et le plafond ; 80 % un toast ; 100 % la question Arrêter, +50 % ou Laisser finir ; Arrêter fait ce que fait Tout arrêter, journalisé « arrêté (budget) »', { options: { budget: '0,0018' } as never }, async ($, on) => {
  const w = world(on)
  stepUsage(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  // Journal vide : les valeurs par défaut (Sonnet medium 0,80 $ + Opus high 2,50 $ + orchestrateur 1 $) ; plafond de l'option, en euros.
  expect(w.asked[0]!).toMatch(/Estimation ≈ 3,96 € \(estimation par défaut\) · plafond 0,01 €\\nLancer ce plan \?/)
  expect(rapportOf(w)).toBe('')
  expect(Object.entries(w.disk).find(([k]) => k.includes('/plans/'))?.[1]).toMatch(/\*\*Budget\*\* : Estimation ≈ 3,96 € \(estimation par défaut\) · plafond 0,01 €/)
  expect((w.states.flow as Flow).budget).toMatchObject({ base: 'defaut', flows: 0 })
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  await $.turn.start({ turnId: 'lead-1' } as never)
  // 1re requête : 86 % du plafond → un toast, une seule fois ; la bande montre la dépense contre le plafond.
  await leadStep($, w)
  expect(w.toasts.filter(t => /revo-flow : Budget à 86 % : 0,01 € sur 0,01 €\./.test(t))).toHaveLength(1)
  expect(budgetQuestions(w)).toEqual([])
  expect((await drawn($, 'terminal', 'AbovePrompt')).text).toMatch(/budget 0,01 € \/ 0,01 €/)
  // 2e requête : 174 % → la question et ses trois réponses ; « +50 % » relève le plafond, le flow continue.
  w.ctl.answer = '+50 %'
  await leadStep($, w)
  expect(budgetQuestions(w)).toHaveLength(1)
  expect(budgetQuestions(w)[0]).toMatch(/Le flow a dépensé 0,01 € pour un plafond de 0,01 €\. Que faire \?/)
  expect(budgetQuestions(w)[0]).toMatch(/Arrêter.*\+50 %.*Laisser finir/)
  expect(Math.abs((w.states.flow as Flow).budget!.plafond! - (0.0018 / 0.92) * 1.5) < 1e-12).toBe(true)
  expect(w.stopped).toEqual([])
  // 3e requête : au-delà du nouveau plafond → la question, une fois pour lui ; « Arrêter » arrête tout, sans redemander.
  w.ctl.answer = 'Arrêter'
  await leadStep($, w)
  expect(budgetQuestions(w)).toHaveLength(2)
  expect(w.asked.some(q => /Arrêter 2 agents/.test(q))).toBe(false)
  expect(w.stopped.sort()).toEqual([api, front].sort())
  expect(w.aborted).toEqual(['lead-1'])
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 'lead-1', reason: 'aborted' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/« Code promo panier » arrêté \(budget\)/)
  expect((w.store.journal as JournalEntry[])[0]).toMatchObject({ isStopped: true, motif: 'budget', budget: { atteint: true } })
  expect(await run($, 'historique')).toMatch(/Code promo panier \(ui-vel\) · .* · arrêté \(budget\)/)
  // Le rapport est écrit quand même, avec le budget.
  expect(rapportOf(w)).toMatch(/\*\*Fin\*\* : arrêté/)
  expect(rapportOf(w)).toMatch(/\*\*Budget\*\* : estimé 3,96 € · plafond 0,01 € · réel 0,01 € · plafond atteint/)
})

test('C7 · budget : dialogue fermé, le flow continue sans plafond (jamais arrêté sur Échap), sans seconde question', { options: { budget: '0,0001' } as never }, async ($, on) => {
  const w = world(on)
  stepUsage(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  await spawn($, 'Front panier')
  w.ctl.answer = DISMISS
  await leadStep($, w)
  expect(budgetQuestions(w)).toHaveLength(1)
  const flow = w.states.flow as Flow
  expect(flow.isStopped).toBeUndefined()
  expect(flow.budget!.plafond).toBeUndefined()
  expect(flow.budget!.atteint).toBe(true)
  await leadStep($, w)
  expect(budgetQuestions(w)).toHaveLength(1)
  expect(w.stopped).toEqual([])
})

test('C7 · budget sans personne à qui demander (claude -p) : arrêté sur le plafond, clos et journalisé sans fin de tour de l’orchestrateur', { options: { budget: '0,0001' } as never }, async ($, on) => {
  const w = world(on)
  stepUsage(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  w.surfaces.length = 0
  w.ctl.answer = DISMISS
  await leadStep($, w)
  expect(budgetQuestions(w)).toHaveLength(1)
  expect(w.stopped).toEqual([front])
  expect((w.states.flow as Flow).phase).toBe('done')
  expect(w.notified.join('\n')).toMatch(/« Code promo panier » arrêté \(budget\)/)
  expect((w.store.journal as JournalEntry[])[0]).toMatchObject({ isStopped: true, motif: 'budget', budget: { atteint: true } })
})

test('budget off : ni estimation au plan, ni plafond, ni question ; la bande ne parle pas de budget', { options: { budget: 'off' } as never }, async ($, on) => {
  const w = world(on)
  stepUsage(on)
  await launch($, w)
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  expect(w.asked[0]!).not.toMatch(/Estimation/)
  expect((w.states.flow as Flow).budget).toBeUndefined()
  await spawn($, 'Front panier')
  for (let i = 0; i < 3; i++) await leadStep($, w)
  expect(budgetQuestions(w)).toEqual([])
  expect((await drawn($, 'terminal', 'AbovePrompt')).text).not.toMatch(/budget/)
})

const PLAN_C8 = {
  ...PLAN,
  criteres: ['Un code promo expiré affiche une erreur sous le champ', 'Le total du panier est arrondi au centime'],
  agents: [...PLAN.agents, { nom: 'Vérificateur', type: 'revo-flow:verifier', modele: 'sonnet', effort: 'medium', taches: [{ titre: 'Juger les critères', type: 'review' }] }],
}

test('C8 · critère ko : la porte verte ne conclut pas, l’orchestrateur reçoit le critère ko et sa preuve ; après correction, un nouveau verdict ; exception acceptée → « vérifié ✓ · critères 1/2 · 1 ko »', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  w.ctl.answer = 'Utiliser'
  await launch($, w)
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_C8 } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  const juge = (await spawn($, 'Vérificateur')).agentId!
  w.status[juge] = 'completed'
  const verdicts = '```json\n[{"id":"C1","verdict":"ok","preuve":"npx vitest run tests/promo.test.ts → ✓ C1"},{"id":"C2","verdict":"ko","preuve":"expected 10.005 to be 10.01"}]\n```'
  await $.turn.complete({ answer: verdicts, durationMs: 1, isAborted: false, turnId: 'v', reason: 'answer', agentId: juge } as never)
  await w.clock.settle()
  // 1. Porte verte, un critère ko : la conclusion est refusée, avec le critère et sa preuve.
  let r = await stop($)
  expect(r.block).toMatch(/Critères d'acceptation \(revo-flow\) : 1 critère ko sur 2\./)
  expect(r.block).toMatch(/- C2 Le total du panier est arrondi au centime : expected 10\.005 to be 10\.01/)
  expect(r.block).toMatch(/relance le vérificateur \(subagent_type « revo-flow:verifier »\) pour un nouveau verdict/)
  expect((await drawn($, 'terminal', 'AbovePrompt')).text).toMatch(/vérif ✓ \d+\/\d+ · critères 1\/2 · 1 ko/)
  // 2. L'orchestrateur corrige : le « ko » d'avant la correction ne vaut plus, un nouveau verdict est exigé.
  await $.tool.call({ tool: 'Edit', file_path: FILE, tool_use_id: 'u2' } as never)
  r = await stop($, { stop_hook_active: true })
  expect(r.block).toMatch(/le code a changé depuis le « ko » de C2 ; un nouveau verdict est obligatoire/)
  // 3. Exception : l'utilisateur accepte de terminer malgré le critère ko ; la conclusion passe.
  w.ctl.answer = 'Terminer malgré'
  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'exception', motif: 'arrondi traité dans un autre ticket' } as never))).toMatch(/accepte de terminer malgré les critères ko/)
  expect(w.asked.at(-1)!).toMatch(/1 critère ko : C2 \(expected 10\.005 to be 10\.01\)\. L’orchestrateur demande une exception : « arrondi traité dans un autre ticket »/)
  expect((await stop($, { stop_hook_active: true })).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/terminé · vérifié ✓ · critères 1\/2 · 1 ko/)
  expect(await run($, 'historique')).toMatch(/· vérif ✓ · critères 1\/2 · 1 ko/)
  expect(rapportOf(w)).toMatch(/Non vérifié : .*C2 ko/)
})

test('revue de la PR #5 · critère ko sans personne : une exception redemandée à chaque block ne repousse pas le plafond ; les verdicts sont gardés pour un rechargement du mod', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  w.ctl.answer = 'Utiliser'
  await launch($, w)
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_C8 } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  const juge = (await spawn($, 'Vérificateur')).agentId!
  w.status[juge] = 'completed'
  const verdicts = '```json\n[{"id":"C1","verdict":"ok","preuve":"vu"},{"id":"C2","verdict":"ko","preuve":"expected 10.005 to be 10.01"}]\n```'
  await $.turn.complete({ answer: verdicts, durationMs: 1, isAborted: false, turnId: 'v', reason: 'answer', agentId: juge } as never)
  await w.clock.settle()
  // Plus personne à qui demander (claude -p) : chaque block est suivi d'une demande d'exception, qui rend « une tentative de plus ».
  w.surfaces.length = 0
  w.ctl.answer = DISMISS
  const exception = async () => JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'exception', motif: 'pas le temps' } as never))
  expect((await stop($)).block).toMatch(/1 critère ko sur 2/)
  // Les verdicts et le compte des blocks sont dans l'atom gardé : un critère ko bloque encore après un rechargement du mod.
  expect(w.states.verifFlow).toMatchObject({ criteresBlocks: 1, verdicts: [{ id: 'C1', verdict: 'ok' }, { id: 'C2', verdict: 'ko' }] })
  expect(await exception()).toMatch(/critères ko soient corrigés/)
  expect((await stop($, { stop_hook_active: true })).block).toMatch(/1 critère ko sur 2/)
  expect(await exception()).toMatch(/critères ko soient corrigés/)
  expect((await stop($, { stop_hook_active: true })).block).toMatch(/1 critère ko sur 2/)
  expect(await exception()).toMatch(/critères ko soient corrigés/)
  // 4e fin de tour : le plafond (3) n'a pas bougé, la question du plafond se termine sans personne, le tour finit.
  expect((await stop($, { stop_hook_active: true })).block).toBeUndefined()
})

test('C8 · sans critère ko, la porte verte conclut ; un critère non vérifiable ne bloque pas mais s’affiche ; sans fichier modifié, « rien à vérifier » (v3.14)', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  w.ctl.answer = 'Utiliser'
  await launch($, w)
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_C8 } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  const juge = (await spawn($, 'Vérificateur')).agentId!
  w.status[juge] = 'completed'
  const verdicts = '```json\n[{"id":"C1","verdict":"ok","preuve":"vitest ✓"},{"id":"C2","verdict":"non-verifiable","preuve":"banc de caisse absent"}]\n```'
  await $.turn.complete({ answer: verdicts, durationMs: 1, isAborted: false, turnId: 'v', reason: 'answer', agentId: juge } as never)
  await w.clock.settle()
  expect((await stop($)).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  // Aucun fichier modifié : la porte n'avait rien à vérifier, elle ne dit pas « vérifié ✓ » (v3.14) ; ce n'est pas une porte aveugle.
  expect(w.notified.join('\n')).toMatch(/terminé · rien à vérifier · critères 1\/2 ·/)
  expect(w.notified.join('\n')).not.toMatch(/ko|vérifié ✓/)
  expect(await run($, 'historique')).toMatch(/· vérif – rien à vérifier · critères 1\/2/)
  expect(rapportOf(w)).toMatch(/\*\*Verdict\*\* : rien à vérifier \(aucun fichier modifié\)/)
  expect(rapportOf(w)).toMatch(/"porte":"verte","porteAveugle":false/)
})

const pannes = (w: ReturnType<typeof world>) => w.asked.filter(q => q.includes("La porte n'a pas pu juger"))

test('C8 · porte en panne : la question (Relancer la porte, Terminer non vérifié, Voir le détail) au lieu de finir en silence ; deux relances au plus ; « non vérifié (porte en panne : …) » partout', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  // typecheck ne rend jamais la main : délai dépassé à chaque lancement, aucune erreur nouvelle à corriger.
  w.runAvant.repond = a => (a.includes('tsc') ? { deny: 'process timed out' } : undefined)
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  w.ctl.answer = undefined
  const fin = stop($)
  await w.clock.settle()
  expect(pannes(w)).toHaveLength(1)
  expect(pannes(w)[0]).toMatch(/La porte n'a pas pu juger : typecheck : délai dépassé \(10 min 00\)\. Relancer la porte, ou terminer non vérifié \?/)
  expect(pannes(w)[0]).toMatch(/Relancer la porte.*Terminer non vérifié.*Voir le détail/)
  expect((w.states.verif as { enAttente?: string }).enAttente).toBe('Porte en panne')
  // Voir le détail : la sortie complète s'ouvre, la question revient.
  w.ctl.pending!('Voir le détail')
  await w.clock.settle()
  expect(w.runs.some(x => x[0] === 'cmd' && x.includes('start'))).toBe(true)
  expect(pannes(w)).toHaveLength(2)
  // Relancer : la porte repart ; deux relances au plus, la question suivante ne le propose plus.
  for (const n of [3, 4]) {
    w.ctl.pending!('Relancer la porte')
    await w.clock.settle()
    expect(pannes(w)).toHaveLength(n)
  }
  expect(pannes(w)[3]).toMatch(/Elle a déjà été relancée deux fois : terminer non vérifié \?/)
  expect(pannes(w)[3]).not.toMatch(/Relancer la porte/)
  w.ctl.pending!('Terminer non vérifié')
  expect((await fin).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/terminé · non vérifié \(porte en panne : typecheck délai dépassé\) · accepté/)
  expect(await run($, 'historique')).toMatch(/· vérif ✗ panne/)
  expect(rapportOf(w)).toMatch(/\*\*Verdict\*\* : non vérifié \(porte en panne : typecheck : délai dépassé \(10 min 00\)\) · accepté par l'utilisateur/)
})

test('C8 · porte en panne sans personne à qui demander (claude -p) : terminé non vérifié, sans « accepté »', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.runAvant.repond = a => (a.includes('tsc') ? { deny: 'process timed out' } : undefined)
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  w.surfaces.length = 0
  w.ctl.answer = DISMISS
  expect((await stop($)).block).toBeUndefined()
  expect(pannes(w)).toHaveLength(1)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/terminé · non vérifié \(porte en panne : typecheck délai dépassé\) ·/)
  expect(w.notified.join('\n')).not.toMatch(/accepté/)
  expect((w.store.journal as JournalEntry[])[0]!.verif).toMatchObject({ etat: 'non-verifie', pannes: ['typecheck : délai dépassé (10 min 00)'] })
})

// ── v3.14 : le vérificateur qui voit, la porte honnête ───────────────────

test('v3.14 · Bash du vérificateur : une variante ciblée de la commande confirmée passe, une option qui écrit non ; le refus liste les commandes', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  w.ctl.answer = 'Utiliser'
  await launch($, w)
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN_C8 } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  const juge = (await spawn($, 'Vérificateur')).agentId!
  const bash = async (command: string, id: string) => (await $.tool.call({ tool: 'Bash', command, agentId: juge, tool_use_id: id } as never)).deny
  expect(await bash('npx tsc --noEmit -p tsconfig.app.json', 'b1')).toBeUndefined()
  expect(await bash('gh api repos/moi/boutique/actions/runners', 'b2')).toBeUndefined()
  expect(await bash('rg -n Promo components', 'b3')).toBeUndefined()
  // Sans --noEmit, tsc écrirait ses .js : la garde de la commande confirmée reste exigée.
  const refus = await bash('npx tsc -p tsconfig.app.json', 'b4')
  expect(refus).toMatch(/commande refusée, le vérificateur est en lecture seule/)
  expect(refus).toMatch(/Commandes confirmées du flow \(« \{fichiers\} » = un ou plusieurs chemins du dépôt\) :\n- npx tsc --noEmit/)
  expect(refus).toMatch(/Une variante ciblée/)
  expect(await bash('gh api -X POST repos/moi/boutique/issues', 'b5')).toMatch(/lecture seule/)
})

test('v3.14 · triche : un as any ajouté garde la porte rouge, l’orchestrateur reçoit la ligne ; l’exception la soumet à l’utilisateur, acceptée la porte repasse au vert', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  const diff = ['diff --git a/components/Basket.vue b/components/Basket.vue', '--- a/components/Basket.vue', '+++ b/components/Basket.vue', '@@ -1 +1,2 @@', ' <template />', '+const total = panier as any', ''].join('\n')
  // Le diff du flow depuis le commit de départ (git diff <commit> --) porte la triche.
  w.runAvant.repond = a =>
    a.includes('diff') && a.at(-1) === '--' && a.at(-2) === COMMIT ? { value: { exitCode: 0, stdout: diff, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } : undefined
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  const r = await stop($)
  expect(r.block).toMatch(/Garde-fous et triches :\n- typage contourné \(as any\) : components\/Basket\.vue \(const total = panier as any\)\./)
  expect(r.block).toMatch(/se soumet à l'utilisateur par cette exception/)
  expect(w.states.verif).toMatchObject({ etat: 'rouge' })
  // Rien n'a été demandé à l'utilisateur avant l'exception : c'est à l'orchestrateur de corriger ou de la demander.
  expect(w.asked.some(q => q.includes('as any'))).toBe(false)
  w.ctl.answer = 'Accepter'
  const ex = JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'exception', motif: 'le type du SDK est faux, ticket ouvert' } as never))
  expect(ex).toMatch(/accepte les triches ; la porte est verte/)
  expect(w.asked.at(-1)!).toMatch(/L’orchestrateur demande une exception pour une triche du diff : typage contourné \(as any\), components\/Basket\.vue \(const total = panier as any\)\. Motif : « le type du SDK est faux, ticket ouvert »/)
  expect((await stop($, { stop_hook_active: true })).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/terminé · vérifié ✓/)
  expect(rapportOf(w)).toMatch(/1 triche détectée/)
  expect(rapportOf(w)).toMatch(/"triches":1/)
})

test('v3.14 · triche refusée sur l’exception : la porte reste rouge ; la suivante passe par la question de fin', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  const diff = ['diff --git a/tests/promo.test.ts b/tests/promo.test.ts', '--- a/tests/promo.test.ts', '+++ b/tests/promo.test.ts', '@@ -1 +1 @@', "-it('C1', () => {})", "+it.skip('C1', () => {})", ''].join('\n')
  w.runAvant.repond = a =>
    a.includes('diff') && a.at(-1) === '--' && a.at(-2) === COMMIT ? { value: { exitCode: 0, stdout: diff, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } : undefined
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  expect((await stop($)).block).toMatch(/- test sauté \(\.skip\) : tests\/promo\.test\.ts/)
  w.ctl.answer = 'Refuser'
  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'exception', motif: 'test instable' } as never))).toMatch(/la porte reste rouge : test sauté \(\.skip\) : tests\/promo\.test\.ts .*refusé par l’utilisateur/)
  expect((await stop($, { stop_hook_active: true })).block).toMatch(/refusé par l’utilisateur, reviens dessus/)
  // Déjà refusée : une nouvelle exception est la question de fin, qui peut terminer non vérifié.
  w.ctl.answer = 'Terminer non vérifié'
  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__verif', action: 'exception', motif: 'test instable' } as never))).toMatch(/accepte de terminer non vérifié/)
  expect(w.asked.at(-1)!).toMatch(/La vérification reste rouge .*test sauté \(\.skip\)/)
  expect((await stop($, { stop_hook_active: true })).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/terminé · non vérifié \(triche détectée\) · accepté/)
})

test('v3.14 · porte aveugle : aucune commande n’a concerné un fichier du flow ; la fin n’est pas bloquée, mais rien ne dit « vérifié ✓ »', async ($, on) => {
  const w = world(on)
  seedVerif(w, WINDOWS)
  w.ctl.answer = 'Ajuster'
  await launch($, w)
  w.ctl.answer = 'Utiliser'
  const fixed = await $.tool.call({
    tool: 'mcp__revo-flow__verif',
    action: 'commandes',
    commandes: [{ id: 'dart-analyze', outil: 'typage', argv: ['dart', 'analyze', '{fichiers}'], portee: 'fichiers', format: 'dart-machine' }],
  } as never)
  expect(JSON.stringify(fixed)).toMatch(/1 commande confirmée par l’utilisateur/)
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  expect((await stop($)).block).toBeUndefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await w.clock.settle()
  expect(w.notified.join('\n')).toMatch(/terminé · non vérifié : porte aveugle/)
  expect(w.notified.join('\n')).not.toMatch(/vérifié ✓/)
  expect(await run($, 'historique')).toMatch(/· vérif – aveugle/)
  const rapport = rapportOf(w)
  expect(rapport).toMatch(/\*\*Verdict\*\* : non vérifié : porte aveugle \(aucune commande n’a concerné un fichier du flow\)/)
  expect(rapport).toMatch(/Non vérifié : .*porte aveugle \(aucune commande n’a concerné un fichier du flow\)/)
  expect(rapport).toMatch(/"porte":"verte","porteAveugle":true/)
})

test('v3.14 · livraison sur porte aveugle : la PR reste proposée, la question et la description disent « non vérifié : porte aveugle »', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false }
  const cmds = depotGithub(w, etat)
  seedVerif(w, WINDOWS)
  w.ctl.answer = 'Ajuster'
  await launch($, w)
  w.ctl.answer = 'Utiliser'
  await $.tool.call({
    tool: 'mcp__revo-flow__verif',
    action: 'commandes',
    commandes: [{ id: 'dart-analyze', outil: 'typage', argv: ['dart', 'analyze', '{fichiers}'], portee: 'fichiers', format: 'dart-machine' }],
  } as never)
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  await $.tool.call({ tool: 'Edit', file_path: FILE, agentId: front, tool_use_id: 'u1' } as never)
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  expect((await stop($)).block).toBeUndefined()
  etat.fini = true
  w.ctl.answer = 'Brouillon'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't9', reason: 'answer' } as never)
  await w.clock.settle()
  const questions = w.asked.filter(q => q.includes('Flow non vérifié : porte aveugle.'))
  expect(questions).toHaveLength(1)
  expect(questions[0]).toContain('ouvrir une PR vers main')
  expect(questionsLivraison(w)).toEqual([])
  const pr = cmds.find(c => c[0] === 'gh')!
  const fichier = pr[pr.indexOf('--body-file') + 1]!
  expect(fichier).toMatch(/\/rapports\/.+\.md$/)
  const corps = Object.entries(w.disk).find(([k]) => k.endsWith(fichier.slice(fichier.indexOf('/rapports/'))))?.[1] ?? ''
  expect(corps).toMatch(/\*\*Verdict\*\* : non vérifié : porte aveugle/)
  expect((w.states.flow as Flow).livraison).toEqual({ url: 'https://github.com/moi/boutique/pull/42', branche: cmds.find(c => c.includes('switch'))!.at(-1)! })
})

test('v3.14 · livraison sans fichier modifié : « rien à vérifier », rien à pousser, ni question ni commande', { options: { architecture: false } }, async ($, on) => {
  const w = world(on)
  const etat = { fini: false }
  const cmds = depotGithub(w, etat)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  seedVerif(w, WINDOWS)
  const { front, api } = await launchVerif($, w)
  w.verifRun.tsc = GREEN
  await endTurn($, w, front, 'completed')
  await endTurn($, w, api, 'completed')
  expect((await stop($)).block).toBeUndefined()
  etat.fini = true
  w.ctl.answer = 'Brouillon'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't9', reason: 'answer' } as never)
  await w.clock.settle()
  expect(rapportOf(w)).toMatch(/\*\*Verdict\*\* : rien à vérifier/)
  expect(w.asked.filter(q => /Flow (non )?vérifié/.test(q))).toEqual([])
  expect(cmds).toEqual([])
  expect((w.states.flow as Flow).livraison).toBeUndefined()
})
