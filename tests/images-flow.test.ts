// Les images jointes (v3.18) au niveau du mod : la demande /revo-flow (transcription), un message pendant le flow (octets), les agents.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Flow } from '../types'
import { BLOC, agentImages, imagesDuMessage, type ImagesCx, type Tranche } from '../hooks/flux/images-io'
import { OSES, diskKey, native, type Os } from './helpers/os'

const NOW = Date.UTC(2026, 11, 16, 20)
const DEMANDE = 'refais le panier comme la maquette'

const PLAN = {
  titre: 'Panier selon la maquette',
  resume: 'Le panier reprend la maquette.',
  agents: [
    { nom: 'Front panier', modele: 'sonnet', effort: 'medium', taches: ['Lire la maquette', 'Refaire le panier'] },
    { nom: 'API promo', modele: 'sonnet', effort: 'medium', taches: ['Lire le schéma', 'Ajouter la mutation'] },
  ],
}

const ligneImage = (chemin: string, promptId = 'p-cmd') =>
  `${JSON.stringify({ type: 'user', promptId, isMeta: true, message: { content: [{ type: 'text', text: `[Image: source: ${chemin}]` }] } })}\n`

/** Le monde d'un flow, réduit à ce que les images demandent : transcription en mémoire, dossier de session, pièces jointes. */
function world(on: On, os: Os) {
  const racine = native(os, 'Dev', 'ui')
  const transcrit = native(os, '.claude', 'projects', 'ui', 's.jsonl')
  const dossier = `${native(os, '.claude', 'projects', 'ui', 's')}/tool-results`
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
  const disk: Record<string, string> = { [diskKey(transcrit)]: ligneImage('/vieux.png', 'p-avant') }
  const lectures: { offset: number; length: number }[] = []
  const ctl = { copieKo: false, infoKo: false, claude: '2.1.349' }
  const toasts: string[] = []
  const contextes: string[] = []
  on('prompt.submit', (_$, e) => {
    contextes.push((e.context ?? []).join('\n'))
    return { text: e.text }
  })
  on('process.run', (_$, e) => ({ value: { exitCode: 0, stdout: e.argv.includes('rev-parse') ? 'c0ffee0\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  on('session.info', () => (ctl.infoKo ? { deny: 'indisponible' } : { value: { transcriptPath: transcrit, promptId: 'p-cmd' } }) as never)
  on('fs.stat', (_$, e) => ({ value: { realPath: e.path, kind: diskKey(e.path) in disk ? 'file' : 'directory', size: disk[diskKey(e.path)]?.length ?? 0 } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('fs.read', (_$, e) => {
    const t = disk[diskKey(e.path)]
    if (t === undefined) return { deny: `ENOENT ${e.path}` } as never
    const { offset, length } = e as unknown as { offset?: number; length?: number }
    if (offset === undefined) return { value: t } as never
    lectures.push({ offset, length: length! })
    return { value: t.slice(offset, offset + length!) } as never
  })
  on('fs.write', (_$, e) => {
    const { text, base64 } = e as unknown as { text?: string; base64?: string }
    disk[diskKey(e.path)] = text ?? base64 ?? JSON.stringify(e)
    return { value: undefined } as never
  })
  on('fs.copy', (_$, e) => {
    const { from, to } = e as unknown as { from: string; to: string }
    if (ctl.copieKo) return { deny: 'EACCES' } as never
    disk[diskKey(to)] = `copie de ${from}`
    return { value: undefined } as never
  })
  on('fs.exists', (_$, e) => ({ value: diskKey(e.path) in disk }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200000 } } }) as never)
  on('session.messages', () => ({ value: [] }) as never)
  on('session.surfaces', () => ({ value: ['terminal'] }) as never)
  on('session.repo', () => ({ value: { root: racine, remote: null, internal: false, name: 'ui' } }) as never)
  const states: Record<string, unknown> = {}
  on('state.set', (_$, e, next) => {
    const w = e as unknown as { key: string; value: unknown }
    states[w.key] = w.value
    return next(e)
  })
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__revo-flow__${(e as unknown as { name: string }).name}` } }) as never)
  on('command.register', () => ({ value: { command: 'revo-flow' } }) as never)
  on('agent.register', (_$, e) => ({ value: { agent: `revo-flow:${(e as unknown as { name: string }).name}` } }) as never)
  on('tool.call', (_$, e) => {
    if (e.tool !== 'AskUserQuestion') return { result: {} as never }
    const { questions } = e as unknown as { questions: { question: string }[] }
    return { result: { questions, answers: { [questions[0]!.question]: 'Lancer' } } as never }
  })
  on('model.complete', () => ({ value: { isAnswered: false, reason: 'empty-reply', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) as never)
  on('ui.toast', (_$, e) => {
    toasts.push((e as unknown as { text: string }).text)
    return { value: undefined } as never
  })
  on('session.version', () => ({ value: { version: ctl.claude, base: ctl.claude } }) as never)
  for (const ev of ['ui.status', 'ui.invalidate', 'ui.close'] as const) on(ev, () => ({ value: undefined }) as never)
  on('ui.panes', () => ({ value: [] }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('agent.list', () => ({ value: [] }) as never)
  const prompts: string[] = []
  on('agent.spawn', (_$, e) => {
    prompts.push(e.prompt)
    return { model: e.model ?? 'inherit', agentId: `a-${prompts.length}` } as never
  })
  const flow = () => states.flow as Flow
  /** Ce que Claude Code écrit après la commande : l'image en base64, puis son chemin. */
  const ecrit = (...lignes: string[]) => void (disk[diskKey(transcrit)] += lignes.join(''))
  return { clock, disk, lectures, ctl, contextes, prompts, toasts, flow, ecrit, dossier }
}

async function demande($: Engine, w: ReturnType<typeof world>) {
  await $.command.run({ command: 'revo-flow', args: DEMANDE } as never)
  await w.clock.advance(1)
  await w.clock.settle()
}
const plan = async ($: Engine) => JSON.stringify(await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never))
const spawn = ($: Engine, description: string, subagentType = 'general-purpose') =>
  $.agent.spawn({ prompt: `Mission de ${description}`, description, subagentType, provider: { kind: 'model' } } as never)
const message = ($: Engine, attachments?: unknown[]) =>
  $.prompt.submit({ text: 'voici la bonne', wait: false, origin: { kind: 'composer' }, ...(attachments ? { attachments } : {}) } as never)

for (const os of OSES) {
  describe(`images jointes (${os.nom})`, () => {
    test('la demande : les images de la commande, copiées dans le dossier de la session, arrivent à chaque agent ; celles d’avant non', async ($, on) => {
      const w = world(on, os)
      await demande($, w)
      expect(w.flow().demande).toMatchObject({ prompt: 'p-cmd' })
      w.ecrit(ligneImage('/Users/x/Desktop/Capture d’écran.png'), ligneImage('/Users/x/IMG.JPG'), ligneImage('/apres.png', 'p-apres'))
      expect(await plan($)).toContain('2 images jointes par l')
      const { images, demande: repere, id } = w.flow()
      expect(repere).toBeUndefined()
      expect(images).toEqual([`${w.dossier}/revo-flow-${id}-demande-1.png`, `${w.dossier}/revo-flow-${id}-demande-2.jpg`])
      await spawn($, 'Front panier')
      await spawn($, 'API promo')
      expect(w.prompts).toHaveLength(2)
      for (const p of w.prompts) {
        expect(p).toContain("## Images jointes par l'utilisateur")
        for (const i of images!) expect(p).toContain(`- ${i}`)
        expect(p).not.toContain('/vieux.png')
        expect(p).not.toContain('/apres.png')
      }
    })

    test('sans image : ni bloc, ni ligne au plan, flow inchangé', async ($, on) => {
      const w = world(on, os)
      await demande($, w)
      expect(await plan($)).not.toMatch(/jointe/)
      await spawn($, 'Front panier')
      expect(w.flow().images).toBeUndefined()
      expect(w.prompts[0]).not.toContain('Images jointes')
    })

    test('copie impossible : le chemin d’origine ; un fichier disparu n’est pas donné', async ($, on) => {
      const w = world(on, os)
      w.ctl.copieKo = true
      w.disk['/la.png'] = 'x'
      await demande($, w)
      w.ecrit(ligneImage('/la.png'), ligneImage('/partie.png'))
      await plan($)
      expect(w.flow().images).toEqual(['/la.png', '/partie.png'])
      await spawn($, 'Front panier')
      expect(w.prompts[0]).toContain('- /la.png')
      expect(w.prompts[0]).not.toContain('/partie.png')
    })

    test('session.info indisponible : le flow part sans images', async ($, on) => {
      const w = world(on, os)
      w.ctl.infoKo = true
      await demande($, w)
      expect(w.flow().demande).toBeUndefined()
      expect(await plan($)).toContain('enregistré')
    })
  })
}

test('une longue transcription se lit par blocs qui se recouvrent : un chemin à cheval sur deux blocs est trouvé une fois', async ($, on) => {
  const w = world(on, OSES[1]!)
  await demande($, w)
  const avant = w.flow().demande!.octet
  const remplissage = `${'A'.repeat(BLOC - 40)}\n`
  w.ecrit(remplissage, ligneImage('/cheval.png'), 'B'.repeat(1000))
  await plan($)
  expect(w.lectures.filter(l => l.offset >= avant).length).toBe(2)
  expect(w.lectures.every(l => l.length <= BLOC)).toBe(true)
  expect(w.flow().images).toHaveLength(1)
})

// ── Un message pendant le flow : les octets ($.prompt.media n'a pas d'événement, donc l'accès est simulé au niveau d'ImagesCx). ──

function cxMessage(phase: Flow['phase'] | undefined, tranches: Record<string, Tranche[]> = {}) {
  let flow = phase ? ({ id: '42', phase } as Flow) : null
  const ecrits: Record<string, string> = {}
  const erreurs: string[] = []
  const cx: ImagesCx = {
    session: async () => ({ transcriptPath: '/p/s.jsonl' }),
    taille: async () => 0,
    lis: async () => '',
    existe: async c => c in ecrits,
    copie: async () => undefined,
    ecris: async (c, b) => void (ecrits[c] = b),
    media: async (id, offset) => {
      const t = tranches[id]?.find((_, i) => i * 3 === offset)
      if (!t) throw new Error('envoi terminé')
      return t
    },
    flow: async () => flow,
    setFlow: async change => void (flow = flow && change(flow)),
    avale: ((lieu: string, repli?: unknown) => () => (erreurs.push(lieu), repli)) as never,
  }
  return { cx, ecrits, erreurs, flow: () => flow }
}

const b64 = (...o: number[]) => btoa(String.fromCharCode(...o))

describe('images d’un message pendant le flow', () => {
  test('les tranches sont recollées, l’image écrite, le flow et l’orchestrateur prévenus, l’agent suivant la reçoit', async () => {
    const w = cxMessage('running', { 'media_abc': [{ base64: b64(1, 2, 3), next: 3 }, { base64: b64(4) }] })
    const contexte = await imagesDuMessage(w.cx, [{ type: 'image', mediaType: 'image/png', id: 'media_abc' }, { type: 'document', id: 'media_doc' }])
    const chemin = '/p/s/tool-results/revo-flow-42-media_abc.png'
    expect(w.ecrits).toEqual({ [chemin]: b64(1, 2, 3, 4) })
    expect(w.flow()!.images).toEqual([chemin])
    expect(contexte.join()).toContain(`- ${chemin}`)
    expect(await agentImages(w.cx)).toContain(`- ${chemin}`)
  })

  test('hors flow, flow fini, sans image : rien n’est lu ni écrit', async () => {
    const piece = [{ type: 'image', id: 'm' }]
    for (const w of [cxMessage(undefined), cxMessage('done')]) expect(await imagesDuMessage(w.cx, piece)).toEqual([])
    const w = cxMessage('running')
    expect(await imagesDuMessage(w.cx, undefined)).toEqual([])
    expect(await imagesDuMessage(w.cx, [{ type: 'image' }])).toEqual([])
    expect(w.erreurs).toEqual([])
  })

  test('image illisible ou lecture en échec : le message part sans contexte, l’erreur est notée', async () => {
    const illisible = cxMessage('running', { m: [{}] })
    expect(await imagesDuMessage(illisible.cx, [{ type: 'image', id: 'm' }])).toEqual([])
    const enPanne = cxMessage('running')
    expect(await imagesDuMessage(enPanne.cx, [{ type: 'image', id: 'm' }])).toEqual([])
    expect(enPanne.erreurs).toEqual(['images.ecriture'])
    expect(enPanne.flow()!.images).toBeUndefined()
  })
})

test('un message sans image pendant un flow part tel quel', async ($, on) => {
  const w = world(on, OSES[1]!)
  await demande($, w)
  w.contextes.length = 0
  await message($)
  expect(w.contextes).toEqual([''])
})

test('version de Claude Code : un toast par session au lancement si elle est trop ancienne, le flow part quand même', async ($, on) => {
  const w = world(on, OSES[1]!)
  w.ctl.claude = '2.1.346'
  await demande($, w)
  await demande($, w)
  expect(w.toasts.filter(t => t.startsWith('revo-flow : Claude Code 2.1.346, 2.1.349 ou plus conseillée'))).toHaveLength(1)
  expect(await plan($)).toContain('enregistré')
})

test('version de Claude Code : à jour, aucun toast', async ($, on) => {
  const w = world(on, OSES[1]!)
  await demande($, w)
  expect(w.toasts.filter(t => t.includes('Claude Code'))).toEqual([])
})
