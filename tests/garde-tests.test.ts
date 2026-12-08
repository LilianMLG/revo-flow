// Les tests moins longs (v3.16) : la détection des commandes de tests larges (module pur), leur refus aux sous-agents d'un flow vérifié,
// et le verrou machine des tests (un seul lancement à la fois, attente plafonnée, verrou abandonné repris, relâché même en erreur), dans
// le hook tool.call de register.tsx et autour des tests de la porte (runGate). Windows et macOS simulés.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import {
  VERROU_ATTENTE_MAX_MS,
  VERROU_MARGE_MS,
  VERROU_PAUSE_MS,
  VERROU_PERIME_MS,
  commandeTests,
  estFichierTest,
  lireDetenteur,
  pauseArgv,
  pauseAvecRepli,
  prendreVerrou,
  refusTests,
  refusVerrou,
  verrouChemin,
  verrouLibre,
  type Detenteur,
  type VerrouIo,
} from '../hooks/garde-tests'
import { runGate, type VerifIo } from '../hooks/verif/runner'
import type { ProjetVerif, VerifCommande } from '../types/verif'
import { OSES, WINDOWS, diskKey, native, type Os } from './helpers/os'

// ── Détection ────────────────────────────────────────────────────────────

const LARGES = [
  'flutter test',
  'flutter test test/features/gps',
  'flutter test test/features/gps/',
  'cd /Users/x/router_app && flutter test --machine test/features/gps',
  'FULL_TESTS=1 flutter test',
  'fvm flutter test -j 4',
  'timeout 600 flutter test --reporter expanded',
  'dart test',
  'sh -c "flutter test test/gps"',
  "bash -lc 'cd app && npm test'",
  'cmd /c flutter test',
  'npm test',
  'npm run test',
  'npm run test:unit',
  'yarn test',
  'pnpm test',
  'pnpm --filter web test',
  'npx vitest',
  'npx vitest run',
  'npx vitest run -t "panier"',
  'vitest',
  'npx jest',
  'jest --coverage',
  'bun test',
  'flutter test test/a_test.dart test/features/gps',
  "flutter test 'test/**/*_test.dart'",
  'flutter test test/a_test.dart && flutter test',
]

const CIBLEES = [
  'flutter test test/features/gps/route_test.dart',
  'flutter test --plain-name "calcule le détour" test/a_test.dart',
  'flutter test --machine -j 1 --reporter expanded test/a_test.dart test/b_test.dart',
  'fvm flutter test test/a_test.dart',
  'cd app && FULL_TESTS=1 flutter test test/a_test.dart',
  'dart test test/a_test.dart -N nom',
  'npx vitest run src/panier.test.ts -t "total"',
  'npm test -- src/panier.test.ts',
  'npm run test -- src/panier.spec.ts',
  'yarn test src/a.spec.tsx',
  'pnpm vitest run src/a.test.ts',
  'npx jest src/a.test.js --runInBand',
  'jest -c jest.config.js src/a.test.mjs',
  'bun test src/a.test.ts',
  'vitest tests/a.test.mjs:12',
  'cmd /c flutter test test\\a_test.dart',
]

const AUTRES = ['flutter analyze', 'flutter pub get', 'npm run build', 'npm run lint', 'git status', 'claude plugin test /x/revo-flow', 'echo flutter test', 'grep -rn "flutter test" docs', 'dart format .', '']

describe('commandeTests : détection des commandes de tests', () => {
  test('larges : sans fichier de test, un dossier, un motif, un filtre de nom, une chaîne dont un maillon est large, sh -c, cmd /c', () => {
    for (const c of LARGES) expect([c, commandeTests(c)?.large]).toEqual([c, true])
  })

  test('ciblées : fichiers de test nommés, avec --plain-name, -t, -N, -j, --reporter, après cd et FULL_TESTS=1', () => {
    for (const c of CIBLEES) expect([c, commandeTests(c)?.large]).toEqual([c, false])
  })

  test('chaque runner est reconnu : flutter, dart, fvm, npm, yarn, pnpm, npx vitest, vitest, npx jest, jest, bun', () => {
    const runners = ['flutter test', 'dart test', 'fvm flutter test', 'npm test', 'npm run test', 'yarn test', 'pnpm test', 'npx vitest', 'vitest run', 'npx jest', 'jest', 'bun test'].map(c => commandeTests(c)?.runner)
    expect(runners).toEqual(['flutter test', 'dart test', 'flutter test', 'npm test', 'npm run test', 'yarn test', 'pnpm test', 'vitest', 'vitest', 'jest', 'jest', 'bun test'])
  })

  test('les autres commandes ne sont pas des tests : analyze, build, lint, echo, grep, claude plugin test', () => {
    for (const c of AUTRES) expect([c, commandeTests(c)]).toEqual([c, undefined])
  })

  test('PowerShell : chemins Windows, fichier nommé ciblé, dossier large', () => {
    expect(commandeTests('flutter test test\\features\\gps\\a_test.dart', 'powershell')?.large).toBe(false)
    expect(commandeTests('flutter test test\\features\\gps', 'powershell')?.large).toBe(true)
  })

  test('fichiers de test : _test.dart, .test.*, .spec.*, suffixe :ligne ; la commande est abrégée', () => {
    expect(['a_test.dart', 'b.test.ts', 'c.spec.tsx', 'd.test.mjs', 'e.test.ts:12', 'f.dart', 'g.ts', 'test'].map(estFichierTest)).toEqual([true, true, true, true, true, false, false, false])
    expect(commandeTests(`flutter test ${'x'.repeat(200)}`)!.commande.length).toBe(80)
  })
})

describe('refusTests : seulement un sous-agent, en flow, porte active, tests larges', () => {
  const large = commandeTests('flutter test test/features/gps')
  const ciblee = commandeTests('flutter test test/a_test.dart')
  test('sous-agent en flow, porte active : tests larges refusés avec le message', () => {
    const m = refusTests(large, { sousAgent: true, porteActive: true })
    expect(m).toMatch(/« flutter test test\/features\/gps » lance des tests larges/)
    expect(m).toMatch(/La porte lancera les tests liés une seule fois, à la fin/)
    expect(m).toMatch(/Tu peux lancer, nommément, les fichiers de test que tu écris ou modifies/)
  })
  test('fichiers explicites, orchestrateur (pas sous-agent), porte off, commande non test : rien', () => {
    expect(refusTests(ciblee, { sousAgent: true, porteActive: true })).toBeUndefined()
    expect(refusTests(large, { sousAgent: false, porteActive: true })).toBeUndefined()
    expect(refusTests(large, { sousAgent: true, porteActive: false })).toBeUndefined()
    expect(refusTests(undefined, { sousAgent: true, porteActive: true })).toBeUndefined()
  })
})

// ── Verrou, avec un faux VerrouIo ────────────────────────────────────────

const T0 = Date.UTC(2026, 11, 8, 9)

/**
 * Un faux disque à un fichier et une horloge que chaque pause fait avancer ; battements gardés pour les déclencher à la main.
 * pauses : les pauses d'attente (VERROU_PAUSE_MS) ; confirmations : les courtes pauses aléatoires avant de relire.
 */
function fauxVerrou(initial?: Detenteur, opt: { pauseAvance?: boolean } = {}) {
  const etat = { texte: initial ? JSON.stringify(initial) : undefined as string | undefined, now: T0, pauses: 0, confirmations: [] as number[], battements: [] as (() => void)[], arrets: 0 }
  const io: VerrouIo = {
    lire: async () => etat.texte,
    ecrire: async t => {
      etat.texte = t
    },
    maintenant: async () => etat.now,
    pause: async ms => {
      if (ms === VERROU_PAUSE_MS) etat.pauses++
      else etat.confirmations.push(ms)
      if (opt.pauseAvance !== false) etat.now += ms
      return ms
    },
    chaque: (_ms, fn) => {
      etat.battements.push(fn)
      return () => {
        etat.arrets++
      }
    },
  }
  return { io, etat, detenteur: () => lireDetenteur(etat.texte) }
}

const autre = (patch: Partial<Detenteur> = {}): Detenteur => ({
  jeton: 'autre-1',
  instance: 'autre-session',
  acteur: 'l’agent « Front »',
  projet: 'router_app',
  commande: 'flutter test test/features/gps',
  depuis: T0 - 60_000,
  vu: T0,
  jusqua: T0 + 30 * 60_000,
  bat: true,
  ...patch,
})

describe('verrou machine des tests', () => {
  test('verrou libre : pris tout de suite, propriétaire écrit, relâché ensuite (fichier vidé, battement arrêté)', async () => {
    const f = fauxVerrou()
    const p = await prendreVerrou(f.io, { acteur: 'l’orchestrateur', projet: 'router_app', commande: 'flutter test test/a_test.dart', dureeMs: 120_000 })
    expect(p.ok).toBe(true)
    expect(f.detenteur()).toMatchObject({ acteur: 'l’orchestrateur', projet: 'router_app', commande: 'flutter test test/a_test.dart', depuis: T0, vu: T0, jusqua: T0 + 180_000 })
    expect(f.etat.pauses).toBe(0)
    // Un battement rafraîchit l'horodatage.
    expect(f.etat.confirmations).toHaveLength(1)
    expect(f.etat.confirmations[0]!).toBeGreaterThanOrEqual(100)
    expect(f.etat.confirmations[0]!).toBeLessThanOrEqual(400)
    f.etat.now += 20_000
    f.etat.battements[0]!()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(f.detenteur()!.vu).toBe(f.etat.now)
    if (p.ok) await p.relacher()
    expect(f.etat.texte).toBe('')
    expect(f.etat.arrets).toBe(1)
  })

  test('attente puis acquisition : le détenteur relâche pendant l’attente', async () => {
    const f = fauxVerrou(autre())
    const pause = f.io.pause
    f.io.pause = async ms => {
      const n = await pause(ms)
      if (ms === VERROU_PAUSE_MS && f.etat.pauses === 3) f.etat.texte = ''
      return n
    }
    const p = await prendreVerrou(f.io, { acteur: 'la porte revo-flow', commande: 'flutter test --machine test/a_test.dart', dureeMs: 600_000 })
    expect(p.ok).toBe(true)
    expect(f.etat.pauses).toBe(3)
    expect(f.detenteur()!.acteur).toBe('la porte revo-flow')
  })

  test('plafond puis refus : au-delà de l’attente maximale, refus clair (qui, depuis quand)', async () => {
    const f = fauxVerrou(autre())
    // Le détenteur bat toujours : son horodatage suit l'horloge.
    const pause = f.io.pause
    f.io.pause = async ms => {
      const n = await pause(ms)
      f.etat.texte = JSON.stringify(autre({ vu: f.etat.now }))
      return n
    }
    const p = await prendreVerrou(f.io, { acteur: 'l’orchestrateur', commande: 'flutter test', dureeMs: 120_000 })
    expect(p.ok).toBe(false)
    if (p.ok) return
    expect(p.attenduMs).toBeGreaterThanOrEqual(VERROU_ATTENTE_MAX_MS)
    expect(f.etat.pauses).toBe(VERROU_ATTENTE_MAX_MS / VERROU_PAUSE_MS)
    const m = refusVerrou(p, f.etat.now)
    expect(m).toMatch(/un autre lancement de tests tourne : l’agent « Front » \(router_app\), « flutter test test\/features\/gps », depuis 11 m 00/)
    expect(m).toMatch(/attendu 10 m 00/)
  })

  test('plafond même si l’horloge ne bouge pas : les pauses comptent', async () => {
    const f = fauxVerrou(autre({ jusqua: Number.MAX_SAFE_INTEGER }), { pauseAvance: false })
    const p = await prendreVerrou(f.io, { acteur: 'x', commande: 'npm test', dureeMs: 1 }, 30_000)
    expect(p.ok).toBe(false)
    expect(f.etat.pauses).toBe(30_000 / VERROU_PAUSE_MS)
  })

  test('verrou abandonné repris : battement trop vieux, délai dépassé, détenteur de cette session sans prise en cours', async () => {
    for (const vieux of [autre({ vu: T0 - VERROU_PERIME_MS - 1 }), autre({ jusqua: T0 - 1 })]) {
      const f = fauxVerrou(vieux)
      const p = await prendreVerrou(f.io, { acteur: 'l’orchestrateur', commande: 'flutter test test/a_test.dart', dureeMs: 1000 })
      expect(p.ok).toBe(true)
      expect(f.etat.pauses).toBe(0)
    }
    // Un détenteur en arrière-plan (sans battement) n'est pas périmé par son horodatage, seulement par sa limite.
    expect(verrouLibre(autre({ bat: false, vu: T0 - 10 * VERROU_PERIME_MS }), T0)).toBe(false)
    // Un verrou au nom de cette instance, sans prise en cours (mod rechargé, appel perdu), est libre.
    expect(verrouLibre(autre({ instance: 'moi' }), T0, 'moi')).toBe(true)
    expect(verrouLibre(undefined, T0)).toBe(true)
    expect(lireDetenteur('{pas du json')).toBeUndefined()
    expect(lireDetenteur('{"jeton":"x"}')).toBeUndefined()
  })

  test('arrière-plan (sansFin) : pas de battement, la relâche ne vide pas le fichier', async () => {
    const f = fauxVerrou()
    const p = await prendreVerrou(f.io, { acteur: 'x', commande: 'flutter test', dureeMs: 600_000, sansFin: true })
    expect(p.ok).toBe(true)
    if (p.ok) await p.relacher()
    expect(f.etat.battements).toHaveLength(0)
    expect(f.detenteur()!.bat).toBe(false)
  })

  test('appel interrompu : on cesse d’attendre', async () => {
    const f = fauxVerrou(autre())
    f.io.arrete = () => true
    const p = await prendreVerrou(f.io, { acteur: 'x', commande: 'flutter test', dureeMs: 1 })
    expect(p.ok).toBe(false)
    expect(f.etat.pauses).toBe(0)
  })

  test('deux prises entrelacées : les deux écrivent, une seule garde le verrou après la relecture, l’autre retourne en attente', async () => {
    // Un disque partagé dont chaque accès cède la main : les deux preneurs lisent « libre » avant que l'un n'écrive.
    const disque = { texte: undefined as string | undefined, now: T0, ecritures: 0 }
    const cede = async () => {
      for (let i = 0; i < 3; i++) await Promise.resolve()
    }
    const ioDe = (alea: number): VerrouIo => ({
      lire: async () => (await cede(), disque.texte),
      ecrire: async t => {
        await cede()
        if (t) disque.ecritures++
        disque.texte = t
      },
      maintenant: async () => disque.now,
      pause: async ms => {
        await cede()
        if (ms === VERROU_PAUSE_MS) disque.now += ms
        return ms
      },
      alea: () => alea,
    })
    const [a, b] = await Promise.all([
      prendreVerrou(ioDe(0), { acteur: 'A', commande: 'flutter test test/a_test.dart', dureeMs: 120_000 }, 3 * VERROU_PAUSE_MS),
      prendreVerrou(ioDe(0.9), { acteur: 'B', commande: 'flutter test test/b_test.dart', dureeMs: 120_000 }, 3 * VERROU_PAUSE_MS),
    ])
    expect(disque.ecritures).toBe(2)
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    const gagnant = a.ok ? 'A' : 'B'
    expect(lireDetenteur(disque.texte)!.acteur).toBe(gagnant)
    const perdant = a.ok ? b : a
    expect(perdant.ok).toBe(false)
    if (!perdant.ok) expect(perdant.detenteur!.acteur).toBe(gagnant)
  })

  test('pause impossible (processus en échec, plus de budget) : refus tout de suite, sans essais à vide', async () => {
    const f = fauxVerrou(autre())
    let essais = 0
    const etat = {}
    f.io.pause = ms =>
      pauseAvecRepli(ms, {
        processus: async () => {
          essais++
          return false
        },
        dormir: async () => undefined,
        reste: () => 1_000,
        etat,
      })
    const p = await prendreVerrou(f.io, { acteur: 'x', commande: 'flutter test', dureeMs: 1 })
    expect(p.ok).toBe(false)
    if (p.ok) return
    expect(p.pauseImpossible).toBe(true)
    expect(essais).toBe(1)
    expect(refusVerrou(p, f.etat.now)).toMatch(/ne peut pas l'attendre ici \(la pause par un processus « sleep » a échoué/)
  })

  test('pause de repli : processus refusé une fois, puis dormir par tranches qui tiennent dans le budget, sans réessayer le processus', async () => {
    let essais = 0
    const dormi: number[] = []
    let reste = 10_000
    const moyens = {
      processus: async () => {
        essais++
        throw new Error('refusé')
      },
      dormir: async (ms: number) => {
        dormi.push(ms)
        reste -= ms
      },
      reste: () => reste,
      etat: {},
    }
    expect(await pauseAvecRepli(3000, moyens)).toBe(3000)
    expect(await pauseAvecRepli(3000, moyens)).toBe(3000)
    expect(await pauseAvecRepli(3000, moyens)).toBe(2000)
    expect(await pauseAvecRepli(3000, moyens)).toBe(0)
    expect(essais).toBe(1)
    expect(dormi).toEqual([3000, 3000, 2000])
    // Le processus qui dort : la pause entière, sans toucher au budget.
    expect(await pauseAvecRepli(3000, { processus: async () => true, etat: {} })).toBe(3000)
    // Sans moyen de dormir : 0.
    expect(await pauseAvecRepli(3000, { processus: async () => false, etat: {} })).toBe(0)
  })

  test('chemin du verrou et pause hors budget, Windows et macOS', () => {
    expect(verrouChemin('C:\\Users\\x')).toBe('C:/Users/x/.claude/revo-flow/tmp/tests.lock')
    expect(verrouChemin('/Users/x/')).toBe('/Users/x/.claude/revo-flow/tmp/tests.lock')
    expect(pauseArgv(3000, false)).toEqual(['sleep', '3'])
    expect(pauseArgv(3000, true)).toEqual(['powershell', '-NoProfile', '-Command', 'Start-Sleep -Milliseconds 3000'])
  })
})

// ── La porte prend le verrou autour de ses tests (runGate) ───────────────

const verifOf = (commandes: VerifCommande[]): ProjetVerif => ({ commandes, manifestes: {}, confirme: { le: 'x', par: 'utilisateur' }, instables: [], pieges: [], bases: [] })
const CMDS: VerifCommande[] = [
  { id: 'typecheck', outil: 'typage', argv: ['npx', 'tsc', '--noEmit'], portee: 'projet', format: 'tsc', source: 'deduit' },
  { id: 'tests', outil: 'tests', argv: ['npm', 'test'], portee: 'projet', format: 'texte', source: 'script' },
]

function ioPorte(os: Os, verrou: VerifIo['verrouTests'], echoue = false) {
  const journal: string[] = []
  let clock = T0
  const io: VerifIo = {
    os: os === WINDOWS ? 'windows' : 'posix',
    racine: native(os, 'dev', 'app'),
    sorties: native(os, '.claude', 'revo-flow', 'verif', 'f1'),
    async run(argv) {
      const nu = argv[0] === 'cmd' ? argv.slice(2) : argv
      journal.push(`run ${nu.join(' ')}`)
      clock += 1000
      if (echoue && nu[0] === 'npm') throw new Error('boum')
      return { exitCode: 0, stdout: '', stderr: '' }
    },
    async write() {},
    async now() {
      return clock
    },
    verrouTests: async commande => {
      journal.push(`verrou ${commande}`)
      const v = await verrou!(commande)
      return {
        ...v,
        relacher: async () => {
          journal.push('relâche')
          await v.relacher()
        },
      }
    },
  }
  return { io, journal }
}

for (const os of OSES) {
  describe(`runGate et le verrou des tests (${os.nom})`, () => {
    test('la porte prend le verrou autour des tests seulement (pas du typage), et le relâche après', async () => {
      const { io, journal } = ioPorte(os, async () => ({ relacher: async () => undefined }))
      const { resultat } = await runGate(io, verifOf(CMDS), { changed: ['src/a.ts'], files: [], commit: 'c' })
      expect(journal).toEqual(['run npx tsc --noEmit', 'verrou npm test', 'run npm test', 'relâche'])
      expect(resultat.commandes.find(c => c.id === 'tests')!.note).toBeUndefined()
    })

    test('la porte relâche le verrou même quand le lancement plante', async () => {
      const { io, journal } = ioPorte(os, async () => ({ relacher: async () => undefined }), true)
      const { resultat } = await runGate(io, verifOf(CMDS), { changed: ['src/a.ts'], files: [], commit: 'c' })
      expect(journal.at(-1)).toBe('relâche')
      expect(resultat.commandes.find(c => c.id === 'tests')!.etat).toBe('erreur')
    })

    test('verrou non obtenu : la porte lance quand même, avec la note', async () => {
      const { io, journal } = ioPorte(os, async () => ({ relacher: async () => undefined, note: 'verrou des tests non obtenu (l’agent « Front ») : lancée quand même' }))
      const { resultat } = await runGate(io, verifOf(CMDS), { changed: ['src/a.ts'], files: [], commit: 'c' })
      expect(journal).toContain('run npm test')
      expect(resultat.commandes.find(c => c.id === 'tests')!.note).toMatch(/verrou des tests non obtenu/)
    })
  })
}

// ── Intégration au hook tool.call (register.tsx) ─────────────────────────

const rootOf = (os: Os) => native(os, 'Documents', 'Front', 'ui-vel')
const NOW = Date.UTC(2026, 10, 29, 9)
const PKG = JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' }, devDependencies: { typescript: '5.6.0' } })
const PLAN = {
  titre: 'Code promo panier',
  agents: [
    { nom: 'Front panier', modele: 'sonnet', effort: 'medium', taches: [{ titre: 'Ajouter le champ', type: 'codage' }] },
    { nom: 'API promo', modele: 'opus', effort: 'high', taches: [{ titre: 'Ajouter la mutation', type: 'codage' }] },
  ],
}

/** Le moteur du flow : store, disque et git en mémoire ; les Bash passent (ou échouent avec `echec`) et sont notés ; les pauses comptées. */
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
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  const pauses: string[][] = []
  on('process.run', (_$, e) => {
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if ((e.argv[0] === 'sleep' && e.argv[1] === '3') || e.argv.includes('Start-Sleep -Milliseconds 3000')) pauses.push([...e.argv])
    if (e.argv.includes('ls-files') || e.argv.includes('status') || e.argv.includes('log') || e.argv.includes('diff')) return out('')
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
  on('session.info', () => ({ value: { transcriptPath: '', scratchpadDir: '/private/tmp/claude-501/s' } }) as never)
  on('state.set', (_$, e, next) => next(e))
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
  const bash: string[] = []
  on('tool.call', (_$, e) => {
    if (e.tool === 'AskUserQuestion') {
      const questions = (e as unknown as { questions: { question: string }[] }).questions
      return { result: { questions, answers: { [questions[0]!.question]: ctl.answer } } as never }
    }
    if (e.tool === 'Bash') bash.push(String((e as unknown as { command: string }).command))
    const echec = (e as unknown as { echec?: unknown }).echec
    if (typeof echec === 'string') return { result: echec as never, isError: true, text: echec } as never
    return { result: {} as never }
  })
  on('model.complete', () => {
    const usage = { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: { isAnswered: false, reason: 'empty-reply', usage } } as never
  })
  on('ui.notify', () => ({ value: { isSent: true } }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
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
  const verrou = diskKey(verrouChemin(os.home))
  return { clock, ctl, bash, disk, pauses, verrou }
}

type World = ReturnType<typeof world>

const spawn = ($: Engine, description: string, subagentType = 'general-purpose') =>
  $.agent.spawn({ prompt: `Mission de ${description}`, description, subagentType, provider: { kind: 'model' } } as never)

/** /revo-flow, commandes confirmées (porte active sauf option verif à off), plan lancé, les deux agents au travail. */
async function enFlow($: Engine, w: World) {
  await $.command.run({ command: 'revo-flow', args: 'ajoute un code promo dans le panier avec validation côté API' } as never)
  await w.clock.advance(1)
  await w.clock.settle()
  w.ctl.answer = 'Lancer'
  await $.tool.call({ tool: 'mcp__revo-flow__plan', ...PLAN } as never)
  const front = (await spawn($, 'Front panier')).agentId!
  const api = (await spawn($, 'API promo')).agentId!
  return { front, api }
}

const bashDe = ($: Engine, command: string, extra: Record<string, unknown> = {}) => $.tool.call({ tool: 'Bash', command, ...extra } as never)
const LARGE = 'flutter test test/features/gps'
const CIBLE = 'flutter test test/features/gps/route_test.dart'

for (const os of OSES) {
  describe(`hook tool.call : tests larges et verrou (${os.nom})`, () => {
    test('sous-agent en flow, porte active : tests larges refusés, la commande ne tourne pas', async ($, on) => {
      const w = world(on, os)
      const { front } = await enFlow($, w)
      const r = await bashDe($, LARGE, { agentId: front })
      expect(r.deny).toMatch(/lance des tests larges/)
      expect(r.deny).toMatch(/La porte lancera les tests liés une seule fois/)
      expect(w.bash).not.toContain(LARGE)
    })

    test('le même sous-agent avec un fichier de test nommé passe, et le verrou est relâché après', async ($, on) => {
      const w = world(on, os)
      const { front } = await enFlow($, w)
      const r = await bashDe($, CIBLE, { agentId: front })
      expect(r.deny).toBeUndefined()
      expect(w.bash).toContain(CIBLE)
      expect(w.disk[w.verrou]).toBe('')
    })

    test('orchestrateur en flow : tests larges permis (verrou pris puis relâché)', async ($, on) => {
      const w = world(on, os)
      await enFlow($, w)
      const r = await bashDe($, LARGE)
      expect(r.deny).toBeUndefined()
      expect(w.bash).toContain(LARGE)
      expect(w.disk[w.verrou]).toBe('')
    })

    test('hors flow : tests larges permis', async ($, on) => {
      const w = world(on, os)
      const r = await bashDe($, 'flutter test', { agentId: 'a-x' })
      expect(r.deny).toBeUndefined()
      expect(w.bash).toContain('flutter test')
    })

    test('vérificateur : jamais refusé par la garde des tests larges', async ($, on) => {
      const w = world(on, os)
      await enFlow($, w)
      const v = (await spawn($, 'Vérificateur', 'revo-flow:verifier')).agentId!
      const r = await bashDe($, LARGE, { agentId: v })
      expect(String(r.deny ?? '')).not.toMatch(/tests larges/)
    })

    test('porte off (option verif) : un sous-agent peut lancer des tests larges', { options: { verif: 'off' } as never }, async ($, on) => {
      const w = world(on, os)
      const { front } = await enFlow($, w)
      const r = await bashDe($, LARGE, { agentId: front })
      expect(r.deny).toBeUndefined()
      expect(w.bash).toContain(LARGE)
    })

    test('verrou tenu par une autre session : attente plafonnée, puis refus « un autre lancement de tests tourne »', async ($, on) => {
      const w = world(on, os)
      w.disk[w.verrou] = JSON.stringify(autre({ depuis: NOW - 120_000, vu: NOW, jusqua: NOW + 3_600_000 }))
      const r = await bashDe($, CIBLE)
      expect(r.deny).toMatch(/un autre lancement de tests tourne : l’agent « Front » \(router_app\), « flutter test test\/features\/gps », depuis 2 m 00/)
      expect(w.bash).not.toContain(CIBLE)
      expect(w.pauses).toHaveLength(VERROU_ATTENTE_MAX_MS / VERROU_PAUSE_MS)
      expect(w.pauses[0]![0]).toBe(os === WINDOWS ? 'powershell' : 'sleep')
    })

    test('verrou abandonné (battement trop vieux) : repris sans attendre', async ($, on) => {
      const w = world(on, os)
      w.disk[w.verrou] = JSON.stringify(autre({ depuis: NOW - 600_000, vu: NOW - VERROU_PERIME_MS - 1_000, jusqua: NOW + 3_600_000 }))
      const r = await bashDe($, CIBLE)
      expect(r.deny).toBeUndefined()
      expect(w.pauses).toHaveLength(0)
      expect(w.disk[w.verrou]).toBe('')
    })

    test('verrou relâché après une commande de tests en erreur : la suivante le reprend', async ($, on) => {
      const w = world(on, os)
      const r1 = await bashDe($, CIBLE, { echec: 'Some tests failed.' })
      expect(r1.isError).toBe(true)
      expect(w.disk[w.verrou]).toBe('')
      const r2 = await bashDe($, 'npx vitest run src/a.test.ts')
      expect(r2.deny).toBeUndefined()
      expect(w.pauses).toHaveLength(0)
    })

    test('vérificateur : une commande que son filtre refuse est refusée avant le verrou, sans attendre', async ($, on) => {
      const w = world(on, os)
      await enFlow($, w)
      const v = (await spawn($, 'Vérificateur', 'revo-flow:verifier')).agentId!
      w.disk[w.verrou] = JSON.stringify(autre({ depuis: NOW, vu: NOW, jusqua: NOW + 3_600_000 }))
      const r = await bashDe($, LARGE, { agentId: v })
      expect(String(r.deny)).not.toMatch(/un autre lancement de tests tourne/)
      expect(String(r.deny)).not.toMatch(/tests larges/)
      expect(w.pauses).toHaveLength(0)
      expect(lireDetenteur(w.disk[w.verrou])!.acteur).toBe('l’agent « Front »')
    })

    test('arrière-plan : le verrou est gardé (sans battement) pendant le timeout de l’appel, 10 min par défaut', async ($, on) => {
      const w = world(on, os)
      const r1 = await bashDe($, CIBLE, { run_in_background: true, timeout: 300_000 })
      expect(r1.deny).toBeUndefined()
      const d1 = lireDetenteur(w.disk[w.verrou])!
      expect([d1.bat, d1.jusqua - d1.depuis]).toEqual([false, 300_000 + VERROU_MARGE_MS])
      w.disk[w.verrou] = ''
      await bashDe($, CIBLE, { run_in_background: true })
      const d2 = lireDetenteur(w.disk[w.verrou])!
      expect(d2.jusqua - d2.depuis).toBe(600_000 + VERROU_MARGE_MS)
    })

    test('une commande qui n’est pas un test ne touche pas au verrou', async ($, on) => {
      const w = world(on, os)
      await bashDe($, 'flutter analyze')
      expect(w.verrou in w.disk).toBe(false)
    })
  })
}
