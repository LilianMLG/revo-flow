// Le mode léger : la règle pure (estLeger) et ce que la consigne, la validation, la réponse du plan et le rapport en disent.
import { describe, expect, test } from 'claude-code/testing'

import { dispatchText, estLeger, LEGER_LIGNE, leadBrief, parsePlan, planQuestion } from '../hooks/lib'
import type { PlanInput } from '../hooks/lib'
import { LEGER_RAPPORT, rapportMarkdown } from '../hooks/rapport'
import type { Flow, Lead } from '../types'

const ag = (nom: string, over: Record<string, unknown> = {}) => ({ nom, modele: 'sonnet', effort: 'medium', taches: ['Faire'], ...over })
const VERIF = ag('Vérificateur', { type: 'revo-flow:verifier', taches: ['Juger'] })
const ok = (agents: unknown[], criteres?: string[]): PlanInput => {
  const r = parsePlan({ titre: 'Petit correctif', agents, ...(criteres ? { criteres } : {}) })
  if (!('plan' in r)) throw new Error(`plan refusé : ${r.error}`)
  return r.plan
}

describe('estLeger', () => {
  test('vrai : un seul agent, 1 ou 2 fichiers déclarés, aucun critère', () => {
    expect(estLeger(ok([ag('Fix', { fichiers: ['hooks/lib.ts'] })]))).toBe(true)
    expect(estLeger(ok([ag('Fix', { fichiers: ['hooks/lib.ts', 'tests/plan.test.ts'] })]))).toBe(true)
    // Un motif compte pour un fichier.
    expect(estLeger(ok([ag('Fix', { fichiers: ['hooks/verif/**'] })]))).toBe(true)
  })

  test('vrai aussi avec un vérificateur dans le plan : il devient facultatif', () => {
    expect(estLeger(ok([ag('Fix', { fichiers: ['hooks/lib.ts'] }), VERIF]))).toBe(true)
  })

  test('faux dès 2 agents, 3 fichiers, aucun fichier déclaré ou 1 critère', () => {
    expect(estLeger(ok([ag('Fix', { fichiers: ['a.ts'] }), ag('Doc', { fichiers: ['README.md'] })]))).toBe(false)
    expect(estLeger(ok([ag('Fix', { fichiers: ['a.ts', 'b.ts', 'c.ts'] })]))).toBe(false)
    expect(estLeger(ok([ag('Fix')]))).toBe(false)
    // Un vérificateur ne compte pas : seul, il ne fait pas un plan léger.
    expect(estLeger(ok([VERIF]))).toBe(false)
    expect(estLeger(ok([ag('Fix', { fichiers: ['a.ts'] })], ['Un code expiré affiche une erreur sous le champ']))).toBe(false)
  })
})

describe('la consigne : effort des tâches annexes', () => {
  test('l’éclaireur Explore et les agents de recherche ou de résumé prennent l’effort low', () => {
    expect(leadBrief(true, true, true, false, true)).toMatch(/effort \(low à xhigh ; low pour l'éclaireur Explore et les agents de pure recherche de fichiers ou de résumé\)/)
  })
})

describe('les textes du mode léger', () => {
  test('consigne : sans mention du mode léger quand l’option est à false, la revue reste obligatoire sans réserve', () => {
    const sans = leadBrief(true, true, true, false, true, false)
    expect(sans).not.toMatch(/mode léger/i)
    expect(sans).toMatch(/Revue d’architecture obligatoire : à la fin/)
    // Le défaut (sans le paramètre) est identique : les appels existants ne changent pas.
    expect(leadBrief(true, true, true, false, true)).toBe(sans)
  })

  test('consigne : option active, la phrase du mode léger et la revue obligatoire hors mode léger', () => {
    const avec = leadBrief(true, true, true, false, true, true)
    expect(avec).toMatch(/Petite demande \(un seul agent, 1 à 2 fichiers déclarés, sans critère\) : revo-flow passe en mode léger, la porte suffit/)
    expect(avec).toMatch(/Revue d’architecture obligatoire hors mode léger : à la fin/)
    // Sans vérification (verif à off), rien n'en parle.
    expect(leadBrief(true, false, true, false, true, true)).not.toMatch(/mode léger/i)
  })

  test('validation et réponse du plan : la ligne du mode léger seulement en léger', () => {
    const p = ok([ag('Fix', { fichiers: ['hooks/lib.ts'] })])
    expect(planQuestion(p, undefined, true)).toContain(LEGER_LIGNE)
    expect(planQuestion(p)).not.toContain('Mode léger')
    expect(dispatchText(p, true).split('\n').at(-1)).toBe(LEGER_LIGNE)
    expect(dispatchText(p)).not.toContain('Mode léger')
  })

  test('rapport : un flow léger sans revue le dit, sans compter l’absence de revue comme non vérifiée', () => {
    const flow = { id: 'f', title: 'Petit correctif', summary: '', project: 'p', branch: 'b', phase: 'done', startedAt: 0, agents: [] } as unknown as Flow
    const lead = { modelId: 'claude-opus-5-5', tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0 } as unknown as Lead
    const leger = rapportMarkdown({ flow: { ...flow, leger: true }, lead, entries: [] })
    expect(leger).toContain(`## Architecture\n\n${LEGER_RAPPORT}`)
    expect(leger).not.toMatch(/pas de revue d'architecture/)
    expect(rapportMarkdown({ flow, lead, entries: [] })).toMatch(/pas de revue d'architecture/)
  })
})
