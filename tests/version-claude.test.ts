// La version de Claude Code conseillée (v3.18) : le conseil, la ligne du doctor, le toast au lancement d'un flow.
import { expect, test } from 'claude-code/testing'
import { doctorText, type DoctorInput } from '../hooks/doctor'
import { CLAUDE_CONSEILLE, conseilClaude, plusAncienne } from '../hooks/version-claude'

test('plusAncienne : compare des nombres, pas du texte ; une version illisible ne l’est jamais', () => {
  expect(plusAncienne('2.1.99', '2.1.349')).toBe(true)
  expect(plusAncienne('2.1.349', '2.1.349')).toBe(false)
  expect(plusAncienne('2.1.349-dev.20261216', '2.1.349')).toBe(false)
  expect(plusAncienne('2.2.0', '2.1.349')).toBe(false)
  expect(plusAncienne('3.0.0', '2.9.9')).toBe(false)
  expect(plusAncienne(undefined, '2.1.349')).toBe(false)
  expect(plusAncienne('inconnue', '2.1.349')).toBe(false)
})

test('conseilClaude : seulement les défauts que la version installée a encore', () => {
  expect(conseilClaude(CLAUDE_CONSEILLE)).toBeUndefined()
  expect(conseilClaude(undefined)).toBeUndefined()
  const v347 = conseilClaude('2.1.347')!
  expect(v347).toMatch(/^2\.1\.347, 2\.1\.349 ou plus conseillée \(claude update\) : avant, /)
  expect(v347).toContain('commit lent')
  expect(v347).toContain('longue consigne')
  const v348 = conseilClaude('2.1.348')!
  expect(v348).not.toContain('commit lent')
  expect(v348).toContain('longue consigne')
})

test('doctor : la ligne Claude Code, avec ou sans projet ; rien quand la version est inconnue', () => {
  const vide = { manifestes: [], commandes: [], confirmation: 'a-confirmer', mode: 'bloquer', crap: true, cache: true, agentsActif: true, stats: null, journal: 0, agents: [], pieges: [] } as DoctorInput
  const ligneDe = (i: DoctorInput) => doctorText(i).split('\n').find(l => l.startsWith('Claude Code'))
  expect(ligneDe({ ...vide, claude: '2.1.349' })).toBe('Claude Code  2.1.349 (conseillée : 2.1.349 ou plus)')
  expect(ligneDe({ ...vide, nom: 'ui', claude: '2.1.346' })).toMatch(/^Claude Code {2}2\.1\.346, 2\.1\.349 ou plus conseillée \(claude update\)/)
  expect(ligneDe(vide)).toBeUndefined()
})
