// Le worktree voisin d'un flow (v3.15) : la liste de git worktree list, le fichier .git d'un worktree lié, et la règle « toutes les
// écritures hors de la racine dans un seul worktree du même dépôt ». Chemins macOS et Windows. Écrits d'après le contrat.
import { describe, expect, test } from 'claude-code/testing'

import { cheminAffiche, dossiersCandidats, ecritDehors, gitdirSous, parseWorktrees, worktreeDuFlow } from '../hooks/worktree'

const PORCELAIN = [
  'worktree /Users/x/Documents/Dev APP/router_app',
  'HEAD 246639a0000000000000000000000000000000000',
  'branch refs/heads/main',
  '',
  'worktree /Users/x/Documents/Dev APP/router_app-1021',
  'HEAD 1021aaa0000000000000000000000000000000000',
  'branch refs/heads/feat/1021',
  '',
  'worktree /Users/x/Documents/Dev APP/router_app-1022',
  'HEAD 1022bbb0000000000000000000000000000000000',
  'detached',
  '',
].join('\n')

const RACINE = '/Users/x/Documents/Dev APP/router_app'
const WT = '/Users/x/Documents/Dev APP/router_app-1021'
const WT2 = '/Users/x/Documents/Dev APP/router_app-1022'
const WTS = parseWorktrees(PORCELAIN)

describe('worktree voisin', () => {
  test('parseWorktrees : les chemins des lignes « worktree », le principal d’abord ; sortie vide ou autre → []', () => {
    expect(WTS).toEqual([RACINE, WT, WT2])
    expect(parseWorktrees('')).toEqual([])
    expect(parseWorktrees('feat/promo\n')).toEqual([])
    expect(parseWorktrees('worktree C:/Users/x/router_app\r\nbranch refs/heads/main\r\n')).toEqual(['C:/Users/x/router_app'])
  })

  test('toutes les écritures hors racine dans un seul worktree : ce worktree ; celles de la racine et du scratchpad ne comptent pas', () => {
    const ecritures = [`${WT}/lib/a.dart`, `${WT}/test/a_test.dart`, `${RACINE}/lib/b.dart`, '/private/tmp/claude-501/s/1/scratchpad/notes.md', '/Users/x/.claude/plans/p.md']
    expect(worktreeDuFlow(RACINE, ecritures, WTS)).toBe(WT)
    expect(ecritDehors(RACINE, ecritures)).toBe(true)
  })

  test('deux worktrees différents, une écriture ailleurs, ou rien dehors : undefined (comportement d’avant)', () => {
    expect(worktreeDuFlow(RACINE, [`${WT}/lib/a.dart`, `${WT2}/lib/a.dart`], WTS)).toBeUndefined()
    expect(worktreeDuFlow(RACINE, [`${WT}/lib/a.dart`, '/Users/x/Documents/Autre/notes.txt'], WTS)).toBeUndefined()
    expect(worktreeDuFlow(RACINE, [`${RACINE}/lib/a.dart`], WTS)).toBeUndefined()
    expect(worktreeDuFlow(RACINE, [], WTS)).toBeUndefined()
    // Le dossier n'est pas un worktree du dépôt : ailleurs.
    expect(worktreeDuFlow(RACINE, ['/Users/x/Documents/Dev APP/router_app-9999/lib/a.dart'], WTS)).toBeUndefined()
    expect(ecritDehors(RACINE, [`${RACINE}/lib/a.dart`, '/private/tmp/claude-501/s/1/scratchpad/x'])).toBe(false)
  })

  test('Windows : antislashs et casse du disque ; un projet dans un sous-dossier du dépôt garde son sous-dossier dans le worktree', () => {
    const wts = ['C:/Users/x/repo', 'C:/Users/x/repo-7']
    expect(worktreeDuFlow('C:\\Users\\x\\repo', ['c:\\users\\x\\REPO-7\\lib\\a.dart'], wts)).toBe('C:/Users/x/repo-7')
    expect(worktreeDuFlow('C:\\Users\\x\\repo\\front', ['C:\\Users\\x\\repo-7\\front\\src\\a.ts'], wts)).toBe('C:/Users/x/repo-7/front')
  })

  test('un worktree rangé dans le dépôt (.claude/worktrees/<nom>) compte comme voisin', () => {
    const dedans = `${RACINE}/.claude/worktrees/agent-1`
    expect(ecritDehors(RACINE, [`${dedans}/lib/a.dart`])).toBe(true)
    expect(worktreeDuFlow(RACINE, [`${dedans}/lib/a.dart`, `${RACINE}/lib/b.dart`], [RACINE, dedans])).toBe(dedans)
  })

  test('sans git worktree list : le fichier .git d’un worktree lié pointe sous le .git/worktrees/ de la racine ; ses dossiers candidats', () => {
    expect(gitdirSous(`gitdir: ${RACINE}/.git/worktrees/router_app-1021\n`, RACINE)).toBe(true)
    expect(gitdirSous('gitdir: /Users/x/autre/.git/worktrees/y\n', RACINE)).toBe(false)
    expect(gitdirSous('ref: refs/heads/main\n', RACINE)).toBe(false)
    expect(gitdirSous('gitdir: C:\\Users\\x\\repo\\.git\\worktrees\\repo-7\r\n', 'C:\\Users\\x\\repo')).toBe(true)
    expect(dossiersCandidats(['/a/b/c/d.dart', '/a/b/e.dart'])).toEqual(['/a/b/c', '/a/b', '/a'])
  })

  test('cheminAffiche : « ../router_app-1021 » pour un voisin, le chemin sinon', () => {
    expect(cheminAffiche(RACINE, WT)).toBe('../router_app-1021')
    expect(cheminAffiche('C:\\Users\\x\\repo', 'C:/Users/x/repo-7')).toBe('../repo-7')
    expect(cheminAffiche(RACINE, '/Volumes/D/wt')).toBe('/Volumes/D/wt')
  })
})
