import { expect, test } from 'claude-code/testing'

import { ecartAgentText, ecartsAgent, observeStep } from '../hooks/lib'
import type { FlowAgent } from '../types'

const plan = (observe?: FlowAgent['observe']) => ({ model: 'opus' as const, effort: 'high' as const, observe })

test('observeStep : modèle, effort envoyé, effort propre', () => {
  expect(observeStep({ model: 'claude-opus-5', effort: 'high' }, false)).toEqual({ modele: 'claude-opus-5', effort: 'high' })
  expect(observeStep({ model: 'claude-haiku-4-5' }, false)).toEqual({ modele: 'claude-haiku-4-5' })
  expect(observeStep({ model: 'claude-opus-5', effort: 'low' }, true)).toEqual({ modele: 'claude-opus-5', effort: 'low', propre: true })
})

test('ecartsAgent : pas d’observation, pas d’écart', () => {
  expect(ecartsAgent(plan())).toEqual({ modele: false, effort: false })
  expect(ecartAgentText(plan())).toBeUndefined()
})

test('ecartsAgent : conforme au plan', () => {
  expect(ecartsAgent(plan({ modele: 'claude-opus-5', effort: 'high' }))).toEqual({ modele: false, effort: false })
})

test('ecartsAgent : écart de modèle (famille) et d’effort', () => {
  expect(ecartsAgent(plan({ modele: 'claude-sonnet-5-5', effort: 'high' }))).toEqual({ modele: true, effort: false })
  expect(ecartsAgent(plan({ modele: 'claude-opus-5', effort: 'medium' }))).toEqual({ modele: false, effort: true })
  expect(ecartAgentText(plan({ modele: 'claude-sonnet-5-5', effort: 'medium' }))).toBe('prévu Opus 5.5 high, observé Sonnet 5.5 medium')
})

test('ecartsAgent : effort propre ou absent n’est pas un écart', () => {
  expect(ecartsAgent(plan({ modele: 'claude-opus-5', effort: 'low', propre: true })).effort).toBe(false)
  expect(ecartsAgent(plan({ modele: 'claude-opus-5' })).effort).toBe(false)
  expect(ecartsAgent(plan({ modele: 'inconnu-1' })).modele).toBe(false)
})
