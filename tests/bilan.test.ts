import { describe, expect, test } from 'claude-code/testing'

import {
  AVANT_313,
  blocBilan,
  bilanText,
  causesDe,
  derniersFlows,
  echecsRecurrents,
  lireRapport,
  motEval,
  scoreParVersion,
  verdictDe,
  type BilanFlow,
  type BilanLu,
  type ScoreVersion,
} from '../hooks/bilan'
import { bilanCommand, dossierRapports, nombreDemande, type BilanCx } from '../hooks/flux/bilan-io'

// ── Fixtures : des rapports tels que revo-flow les écrit ─────────────────

/** Un rapport de la 3.5 : ni « En clair », ni revue d'architecture ; critères sans verdict. */
const ANCIEN = `# Rapport : Fin de trajet hors réseau (#694)

**Projet** : router_app · 693-5xx-garde-la-file
**Fin** : terminé, le 2026-11-05 19:43

## Demande et plan

**Demande** : fais-moi cette US

**1 agent · 5/5 tâches faites**

### codeur-694

Opus 5.5 · effort high · general-purpose · done

1. ✓ Lire _finishTrip \`analyse\`

## Fichiers modifiés

*Absent : aucun fichier modifié pendant ce flow.*

## Vérification (porte)

**Verdict** : vérifié ✓
**Tentatives** : 1
**Durée** : 39 s
**Erreurs** : 0 nouvelle · 24 préexistantes

Commandes lancées :

- ✓ \`dart-analyze\` : 0 nouvelle · 2 s
- ✓ \`flutter-test\` : 0 nouvelle · 16 s

*Aucune exception accordée.*

## Critères d'acceptation

*Pas de verdict du vérificateur.*

- **C1** Si completeTrip lève une SocketException, la navigation s'arrête : sans verdict
- **C2** Le récap s'ouvre en moins de 10 s : sans verdict

**Preuve web** : *Absent : le vérificateur n’a pas demandé le navigateur.*

## Durée, coût et tokens

**Durée** : 8 m 04 (fini le 2026-11-05 19:43)
**Coût** : 0,92 €
`

/** Un rapport de la 3.12 : « En clair », porte aveugle, triches, architecture conforme, preuve mobile sans capture. */
const EN_CLAIR = `# Rapport : Limites de tonnage au-delà de 150 km (#1038)

**Projet** : router_app · feat/1038-tonnage
**Fin** : terminé, le 2026-12-04 10:33

## En clair

Changé : 4 fichiers, 3 agents : Limites de tonnage au-delà de 150 km (#1038)
Vérifié : critères 2/4, revue d'architecture.
Non vérifié : 2 triches détectées ; dart-format : aucun fichier concerné ; dart-analyze : aucun fichier concerné ; flutter-test : aucun fichier concerné ; crap : aucun fichier analysable ; C3 non vérifiable ; C4 non vérifiable.

## Demande et plan

**3 agents · 9/9 tâches faites**

## Vérification (porte)

**Verdict** : vérifié ✓
**Tentatives** : 1

Commandes lancées :

- – \`dart-format\` : sautée (aucun fichier concerné)
- – \`dart-analyze\` : sautée (aucun fichier concerné)
- – \`flutter-test\` : sautée (aucun fichier concerné)
- – \`crap\` : sautée (aucun fichier analysable)

Exceptions :

- 2 triches détectées (tests affaiblis ou contournés).

## Critères d'acceptation

**2/4 critères ok**

- **C1** Le calcul : passe au-delà de 150 km : ok ✓
  > test vert
- **C2** La limite s'affiche : ok ✓ · preuve mobile
- **C3** Recette sur l'A51 : non vérifiable
- **C4** Le quota ORS tient : non vérifiable

**Preuve mobile** : app Flutter « flutter run » sur SM A515F, aucune capture

## Architecture

**Revue du vérificateur** : conforme ✓
> 4 fichiers lus

## Score CRAP

- ⚠ \`lib/features/gps/gps_map_screen.dart:120\` _build : CRAP 45 (complexité 12)
`

/** Un rapport léger, rouge accepté, sans « En clair ». */
const LEGER_ROUGE = `# Rapport : Corriger un libellé

**Projet** : router_app · fix/libelle
**Fin** : terminé, le 2026-11-20 08:00

**1 agent · 2/2 tâches faites**

## Vérification (porte)

**Verdict** : non vérifié ✗ · accepté par l'utilisateur

- ✗ \`dart-analyze\` : 1 nouvelle · 2 s

## Architecture

Mode léger : porte seule, sans revue d'architecture.
`

const bilan = (over: Partial<BilanFlow> = {}): BilanFlow => ({
  v: 1,
  version: '3.13.0',
  projet: 'router_app',
  fin: '2026-12-06T09:00:00.000Z',
  leger: false,
  porte: 'verte',
  porteAveugle: false,
  criteres: { total: 3, ok: 3, ko: 0, nonVerifiable: 0, sansVerdict: 0 },
  archi: 'conforme',
  triches: 0,
  preuve: {},
  agents: 2,
  coutUsd: 1.25,
  ...over,
})

/** Un rapport de la 3.13 : l'en-tête, des sections qui disent autre chose, et le bloc, qui fait foi. */
const nouveau = (titre: string, b: BilanFlow) => `# Rapport : ${titre}

**Projet** : autre-projet · main
**Fin** : terminé, le 2026-01-01 00:00

**Verdict** : non vérifié ✗

${blocBilan(b)}
`

const lu = (over: Partial<BilanLu> = {}): BilanLu => ({ ...bilan(), titre: 'Un flow', version: '3.13.0', ...over }) as BilanLu

// ── Lecture ──────────────────────────────────────────────────────────────

describe('lireRapport', () => {
  test('ancien rapport sans « En clair » : projet sans la branche, fin, porte, critères sans verdict, porte aveugle (aucun fichier), version « avant 3.13 »', () => {
    expect(lireRapport(ANCIEN)).toEqual({
      v: 1,
      titre: 'Fin de trajet hors réseau (#694)',
      version: AVANT_313,
      projet: 'router_app',
      fin: '2026-11-05T19:43',
      leger: false,
      porte: 'verte',
      porteAveugle: true,
      criteres: { total: 2, ok: 0, ko: 0, nonVerifiable: 0, sansVerdict: 2 },
      archi: 'absente',
      triches: 0,
      preuve: {},
      agents: 1,
    })
  })

  test('rapport avec « En clair » : commandes sans fichier concerné, triches, critères ok et non vérifiables, architecture conforme, preuve mobile ratée', () => {
    const b = lireRapport(EN_CLAIR)!
    expect(b.porte).toBe('verte')
    expect(b.porteAveugle).toBe(true)
    expect(b.triches).toBe(2)
    expect(b.criteres).toEqual({ total: 4, ok: 2, ko: 0, nonVerifiable: 2, sansVerdict: 0 })
    expect(b.archi).toBe('conforme')
    expect(b.preuve).toEqual({ mobile: 'ratee' })
    expect(b.agents).toBe(3)
    // La ligne CRAP (« - ⚠ `fichier:ligne` message ») n'est pas une commande de la porte.
    expect(lireRapport(EN_CLAIR.replace('- – `dart-analyze` : sautée (aucun fichier concerné)', '- ✓ `dart-analyze` : 0 nouvelle · 3 s'))!.porteAveugle).toBe(false)
  })

  test('mode léger et rouge accepté ; une revue ko ; une porte absente ou observée', () => {
    const b = lireRapport(LEGER_ROUGE)!
    expect([b.leger, b.archi, b.porte, b.criteres.total]).toEqual([true, 'leger', 'acceptee', 0])
    expect(lireRapport(EN_CLAIR.replace('conforme ✓', 'ko ✗'))!.archi).toBe('ko')
    expect(lireRapport(EN_CLAIR.replace('conforme ✓', 'terminé sans revue (décision de l’utilisateur)'))!.archi).toBe('absente')
    expect(lireRapport(ANCIEN.replace('vérifié ✓', 'observé (non bloquant)'))!.porte).toBe('absente')
    expect(lireRapport(ANCIEN.replace('**Verdict** : vérifié ✓', '*Absent : pas de porte de vérification pour ce flow.*'))!.porte).toBe('absente')
    expect(lireRapport(ANCIEN.replace('vérifié ✓', 'non vérifié ✗'))!.porte).toBe('rouge')
  })

  test('preuve web : des captures, ok ; serveur refusé, ratée', () => {
    const avec = ANCIEN.replace('*Absent : le vérificateur n’a pas demandé le navigateur.*', 'serveur « npm run dev » sur http://localhost:3000 (démarré par revo-flow), 2 captures : [a](<a>), [b](<b>)')
    expect(lireRapport(avec)!.preuve).toEqual({ web: 'ok' })
    const refuse = ANCIEN.replace('*Absent : le vérificateur n’a pas demandé le navigateur.*', 'serveur non démarré (choix de l’utilisateur) : les critères web sont non vérifiables')
    expect(lireRapport(refuse)!.preuve).toEqual({ web: 'ratee' })
  })

  test('le bloc fait foi sur les sections ; un bloc illisible retombe sur les sections ; un texte sans titre de rapport est écarté', () => {
    const b = lireRapport(nouveau('Bloc', bilan({ triches: 1, porteAveugle: true })))!
    expect(b).toMatchObject({ titre: 'Bloc', version: '3.13.0', projet: 'router_app', porte: 'verte', triches: 1, porteAveugle: true, coutUsd: 1.25 })
    const sansVersion = bilan()
    delete sansVersion.version
    expect(lireRapport(nouveau('Bloc', sansVersion))!.version).toBe('version inconnue')
    // Des valeurs inconnues prennent le défaut sûr.
    const bizarre = lireRapport(nouveau('Bloc', { ...bilan(), porte: 'jaune', archi: 42, triches: -3, preuve: { mobile: 'peut-être' } } as never))!
    expect([bizarre.porte, bizarre.archi, bizarre.triches, bizarre.preuve]).toEqual(['absente', 'absente', 0, {}])
    const casse = lireRapport(`${ANCIEN}\n<!-- revo-flow:bilan {pas du json} -->\n`)!
    expect([casse.version, casse.projet]).toEqual([AVANT_313, 'router_app'])
    expect(lireRapport('# Plan : autre chose')).toBeUndefined()
    expect(lireRapport(undefined as never)).toBeUndefined()
  })
})

// ── Verdicts et causes ───────────────────────────────────────────────────

describe('verdicts et causes', () => {
  test('solide : porte verte, non aveugle, critères tous ok, architecture conforme, 0 triche ; léger sans critère aussi', () => {
    expect(verdictDe(lu())).toBe('solide')
    expect(verdictDe(lu({ leger: true, archi: 'leger', criteres: { total: 0, ok: 0, ko: 0, nonVerifiable: 0, sansVerdict: 0 } }))).toBe('solide')
  })

  test('fragile : porte verte mais aveugle, triche, critère non vérifiable, sans critère hors léger, architecture absente', () => {
    const vide = { total: 0, ok: 0, ko: 0, nonVerifiable: 0, sansVerdict: 0 }
    for (const over of [{ porteAveugle: true }, { triches: 1 }, { criteres: { ...vide, total: 2, ok: 1, nonVerifiable: 1 } }, { criteres: vide }, { archi: 'absente' as const }]) {
      expect(verdictDe(lu(over))).toBe('fragile')
    }
  })

  test('rouge : porte rouge, acceptée rouge ou absente', () => {
    for (const porte of ['rouge', 'acceptee', 'absente'] as const) expect(verdictDe(lu({ porte }))).toBe('rouge')
  })

  test('causesDe : ce qui a cloché, en clair', () => {
    const b = lu({ porteAveugle: true, triches: 2, criteres: { total: 4, ok: 0, ko: 1, nonVerifiable: 3, sansVerdict: 0 }, archi: 'ko', preuve: { mobile: 'ratee' } })
    expect(causesDe(b).map(c => c.texte)).toEqual(['porte aveugle', '3 critères non vérifiables', '1 critère ko', 'triche ×2', "revue d'architecture ko", 'preuve mobile ratée'])
    expect(causesDe(lu())).toEqual([])
    expect(causesDe(lu({ criteres: { total: 0, ok: 0, ko: 0, nonVerifiable: 0, sansVerdict: 0 } })).map(c => c.texte)).toEqual(['aucun critère'])
  })

  test('echecsRecurrents : les 5 causes les plus fréquentes, avec leur nombre de flows', () => {
    const flows = [
      lu({ porteAveugle: true, triches: 3 }),
      lu({ porteAveugle: true, archi: 'ko' }),
      lu({ porteAveugle: true, triches: 1, porte: 'rouge' }),
      lu({ preuve: { web: 'ratee' }, archi: 'absente' }),
      lu({ criteres: { total: 2, ok: 0, ko: 0, nonVerifiable: 0, sansVerdict: 2 } }),
    ]
    const r = echecsRecurrents(flows)
    expect(r.slice(0, 2)).toEqual([{ cle: 'porte aveugle', flows: 3 }, { cle: 'triche', flows: 2 }])
    expect(r).toHaveLength(5)
  })
})

// ── Score par version (l'éval) ───────────────────────────────────────────

describe('score par version', () => {
  const sv = (over: Partial<ScoreVersion>): ScoreVersion => ({ version: '3.13.0', flows: 10, solides: 20, prouves: 60, flous: 30, trichesParFlow: 0.5, ...over })

  test('scoreParVersion : versions triées (avant 3.13 d’abord), % solides, % prouvés, % flous, triches par flow', () => {
    const flows = [
      lu({ version: '3.13.0' }),
      lu({ version: AVANT_313, triches: 3, criteres: { total: 4, ok: 1, ko: 0, nonVerifiable: 2, sansVerdict: 1 } }),
      lu({ version: '3.9.0' }),
      lu({ version: AVANT_313, criteres: { total: 4, ok: 4, ko: 0, nonVerifiable: 0, sansVerdict: 0 } }),
      lu({ version: '3.13.0', porteAveugle: true }),
    ]
    const s = scoreParVersion(flows)
    expect(s.map(x => x.version)).toEqual([AVANT_313, '3.9.0', '3.13.0'])
    expect(s[0]).toEqual({ version: AVANT_313, flows: 2, solides: 50, prouves: 63, flous: 38, trichesParFlow: 1.5 })
    expect(s[2]).toMatchObject({ flows: 2, solides: 50, prouves: 100, flous: 0, trichesParFlow: 0 })
  })

  test('motEval : garde si % solides monte sans que % prouvés baisse, à revoir si l’un baisse, stable sinon, trop peu sous 5 flows', () => {
    expect(motEval(sv({ version: '3.12.0' }), sv({ solides: 40 }))).toBe('garde')
    expect(motEval(sv({}), sv({ solides: 10 }))).toBe('à revoir')
    expect(motEval(sv({}), sv({ solides: 40, prouves: 50 }))).toBe('à revoir')
    expect(motEval(sv({}), sv({}))).toBe('stable')
    expect(motEval(sv({}), sv({ flows: 4, solides: 90 }))).toBe('trop peu de flows')
  })
})

// ── Le texte de /revo-flow bilan ─────────────────────────────────────────

describe('bilanText', () => {
  const textes = [
    ANCIEN,
    EN_CLAIR,
    LEGER_ROUGE,
    nouveau('Solide 1', bilan({ fin: '2026-12-06T09:00:00.000Z' })),
    nouveau('Autre projet', bilan({ projet: 'router-console' })),
    'pas un rapport',
  ]

  test('les flows du projet seulement, les plus récents d’abord, une ligne chacun avec ce qui a cloché', () => {
    const t = bilanText(textes, 'router_app')
    expect(t).toMatch(/^revo-flow bilan · router_app : 4 flows, du 2026-11-05 au 2026-12-06 : 1 solide · 2 fragiles · 1 rouge/)
    expect(t).not.toContain('Autre projet')
    const lignes = t.split('\n').filter(l => l.startsWith('- 20'))
    expect(lignes[0]).toBe('- 2026-12-06 · solide  · Solide 1')
    expect(lignes[1]).toBe('- 2026-12-04 · fragile · Limites de tonnage au-delà de 150 km (#1038) : porte aveugle, 2 critères non vérifiables, triche ×2, preuve mobile ratée')
    expect(lignes[2]).toBe('- 2026-11-20 · rouge   · Corriger un libellé : fini rouge accepté')
    expect(lignes[3]).toContain('porte aveugle, 2 critères sans verdict, pas de revue d\'architecture')
    expect(t).toContain('Échecs récurrents :\n1. porte aveugle : 2 flows')
    expect(t).toContain(`- ${AVANT_313} : 3 flows · 0 % solides · 33 % critères prouvés · 67 % non vérifiables ou sans verdict · 0,7 triche par flow`)
    expect(t).toContain('- 3.13.0 : 1 flow · 100 % solides')
    expect(t).toContain(`3.13.0 contre ${AVANT_313} : solides 0 % → 100 % ↑, prouvés 33 % → 100 % ↑ : trop peu de flows.`)
  })

  test('n derniers flows ; aucun rapport ; une seule version', () => {
    expect(derniersFlows(textes, 'router_app', 2).map(b => b.titre)).toEqual(['Solide 1', 'Limites de tonnage au-delà de 150 km (#1038)'])
    expect(bilanText(textes, 'inconnu')).toBe('revo-flow bilan · inconnu : aucun rapport de flow pour ce projet.')
    expect(bilanText([ANCIEN], 'router_app')).toContain('Une seule version dans ces flows : rien à comparer.')
  })
})

// ── /revo-flow bilan : la lecture du dossier ─────────────────────────────

/** Un contexte de bilan sur un disque en mémoire : le dépôt de la session et le dossier des rapports. */
function cxDe(fichiers: Record<string, string>, opts: { repo?: string | null; home?: string } = {}): { cx: BilanCx; listes: string[] } {
  const listes: string[] = []
  const home = opts.home ?? '/Users/x'
  const dossier = `${home}/.claude/revo-flow/rapports`
  const io = {
    fs: {
      list: async (p: string) => {
        listes.push(p)
        if (p !== dossier) throw new Error(`ENOENT ${p}`)
        return [...Object.keys(fichiers).map(name => ({ name, kind: 'file' })), { name: 'archives', kind: 'directory' }]
      },
      read: async (p: string) => {
        const nom = p.slice(dossier.length + 1)
        if (!(nom in fichiers)) throw new Error(`ENOENT ${p}`)
        return fichiers[nom]!
      },
    },
    home: async () => opts.home ?? home,
    repo: async () => (opts.repo === null ? null : { root: opts.repo ?? '/Users/x/Documents/Dev APP/router_app' }),
    root: async () => {
      throw new Error('pas de dossier')
    },
  }
  return { cx: { io: io as never, avale: ((_ou: string, repli?: unknown) => () => repli) as never }, listes }
}

describe('bilanCommand', () => {
  test('lit les .md du dossier des rapports et rend le bilan du projet de la session', async () => {
    const { cx, listes } = cxDe({ 'a.md': ANCIEN, 'b.md': EN_CLAIR, 'notes.txt': LEGER_ROUGE })
    const t = await bilanCommand(cx)
    expect(listes).toEqual(['/Users/x/.claude/revo-flow/rapports'])
    expect(t).toMatch(/^revo-flow bilan · router_app : 2 flows/)
    expect(t).not.toContain('Corriger un libellé')
    expect((await bilanCommand(cx, '1')).split('\n')[0]).toMatch(/: 1 flow, du 2026-12-04 au 2026-12-04/)
  })

  test('chemins Windows, dossier absent, pas de projet', async () => {
    expect(dossierRapports('C:\\Users\\x')).toBe('C:/Users/x/.claude/revo-flow/rapports')
    expect(dossierRapports(undefined)).toBeUndefined()
    // Le dossier des rapports suit le dossier personnel.
    const { cx, listes } = cxDe({ 'a.md': ANCIEN }, { home: '/ailleurs' })
    expect(await bilanCommand(cx)).toMatch(/router_app : 1 flow/)
    expect(listes).toEqual(['/ailleurs/.claude/revo-flow/rapports'])
    const vide = cxDe({}, {}).cx
    expect(await bilanCommand(vide)).toBe('revo-flow bilan · router_app : aucun rapport de flow pour ce projet.')
    expect(await bilanCommand(cxDe({}, { repo: null }).cx)).toBe('revo-flow bilan : pas de projet git ici.')
  })

  test('nombreDemande : 30 par défaut, au moins 1', () => {
    expect([nombreDemande(undefined), nombreDemande('12'), nombreDemande('0'), nombreDemande('x')]).toEqual([30, 12, 30, 30])
  })
})
