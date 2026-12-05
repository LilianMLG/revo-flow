import { describe, expect, test } from 'claude-code/testing'

import { FICHIERS_MAX, HUB_FLOWS, lisNoter, majHubFlows, nomNoteFlow, renduNoteFlow, resoudreLiens, verdictNote, type NoteFlowEntree } from '../hooks/coffre-note'
import type { CoffreIndex, CoffreNote } from '../types/coffre'

const FENCE = String.fromCharCode(96).repeat(3)
const note = (nom: string, aliases: string[] = []): CoffreNote => ({ chemin: 'revo-flow/' + nom + '.md', nom, aliases, tags: [], resume: '', titres: [], liens: [], corps: '' })
const index: CoffreIndex = {
  coffre: 'Cerveau',
  racine: '/Users/x/Cerveau',
  notes: [note('router_app', ['Router']), note('Pièges du mod revo-flow', ['pieges mod']), note('coffre-obsidian')],
  retroliens: {},
  tronque: false,
}

const entree = (over: Partial<NoteFlowEntree> = {}): NoteFlowEntree => ({
  titre: 'Note de flow dans le coffre',
  date: '2026-11-29',
  projet: 'Router',
  branche: 'revo/coffre-obsidian-flow-2',
  porte: 'verifie',
  criteres: [{ id: 'C1', verdict: 'ok' }, { id: 'C2', verdict: 'ko' }, { id: 'C3' }],
  duree: '12 min',
  cout: '0,84 €',
  fichiers: ['hooks/coffre-note.ts', 'hooks/secrets.ts'],
  papercuts: ['psql ignore PGDATABASE'],
  notesLues: ['Pièges du mod revo-flow', 'Note disparue'],
  fiches: ['coffre-obsidian', 'rapport-flow'],
  rapport: '~/.claude/revo-flow/rapports/note.md',
  declare: {
    resume: 'La note de flow est écrite au modèle.',
    fait: ['hooks/coffre-note.ts : rendu pur'],
    decisions: ['séparer le constaté du déclaré : piste 1 de la Veille (écarté : tout mélanger)'],
    pieges: ['un lien vers [[pieges mod]] passe par l’alias'],
  },
  ...over,
})

/** Le texte de la section qui suit ce titre, jusqu'au titre suivant de même niveau ou plus haut. */
const sectionDe = (texte: string, titre: string): string => {
  const i = texte.indexOf('\n' + titre + '\n')
  if (i < 0) return ''
  const niveau = titre.split(' ')[0]!
  const reste = texte.slice(i + titre.length + 2)
  const fin = reste.search(new RegExp('\\n#{1,' + niveau.length + '} '))
  return fin < 0 ? reste : reste.slice(0, fin)
}

describe('renduNoteFlow', () => {
  test('frontmatter au modèle : type flow, tags du projet, maj, branche, verdict, coût, notes lues, source du rapport', () => {
    const t = renduNoteFlow(entree(), index)
    const front = t.slice(0, t.indexOf('\n---\n', 4) + 5)
    expect(t.startsWith('---\ntype: flow\n')).toBe(true)
    expect(front).toContain('tags: [revo-flow, flow, projet/Router]\n')
    expect(front).toContain('maj: 2026-11-29\n')
    expect(front).toContain('branche: revo/coffre-obsidian-flow-2\n')
    expect(front).toContain('verdict: vérifié\n')
    expect(front).toContain('cout: "0,84 €"\n')
    expect(front).toContain('notes-lues: [Pièges du mod revo-flow, Note disparue]\n')
    expect(front).toContain('sources:\n  - ~/.claude/revo-flow/rapports/note.md\n')
    expect(front).not.toContain('flow/auto')
  })

  test('le constaté et le déclaré sont deux sections distinctes ; le déclaré est dit non vérifié', () => {
    const t = renduNoteFlow(entree(), index)
    expect(t).toContain('\n# Note de flow dans le coffre\n')
    const constate = sectionDe(t, '## Constaté par revo-flow')
    expect(constate).toContain('- Porte de vérification : vérifié ✓')
    expect(constate).toContain('- Critères : C1 ok ✓, C2 ko ✗, C3 sans verdict')
    expect(constate).toContain('- Durée : 12 min')
    expect(constate).toContain('- Coût : 0,84 €')
    expect(sectionDe(t, '### Fichiers modifiés')).toContain('- hooks/coffre-note.ts\n- hooks/secrets.ts')
    expect(constate).not.toContain('La note de flow est écrite')
    const declare = sectionDe(t, "## Déclaré par l'orchestrateur")
    expect(declare).toContain('*Non vérifié par revo-flow')
    expect(declare).toContain('La note de flow est écrite au modèle.')
    expect(sectionDe(t, '### Fait')).toContain('- hooks/coffre-note.ts : rendu pur')
    expect(sectionDe(t, '### Décisions')).toContain('- séparer le constaté du déclaré')
    expect(t.indexOf('## Constaté par revo-flow')).toBeLessThan(t.indexOf("## Déclaré par l'orchestrateur"))
  })

  test('le constaté cite les notes du coffre servies (liens résolus, les autres en texte) et le rapport du flow', () => {
    const constate = sectionDe(renduNoteFlow(entree(), index), '## Constaté par revo-flow')
    expect(constate).toContain('- Notes du coffre servies : [[Pièges du mod revo-flow]], Note disparue\n')
    expect(constate).toContain('- Rapport du flow : `~/.claude/revo-flow/rapports/note.md`\n')
    const sans = sectionDe(renduNoteFlow(entree({ notesLues: [], rapport: undefined }), index), '## Constaté par revo-flow')
    expect(sans).not.toContain('Notes du coffre servies')
    expect(sans).not.toContain('Rapport du flow')
  })

  test('une section vide est omise', () => {
    const t = renduNoteFlow(entree({ declare: { fait: ['a.ts'] }, papercuts: [], criteres: [], duree: '' }), index)
    expect(t).not.toContain('### Décisions')
    expect(t).not.toContain('### Pièges')
    expect(t).not.toContain('### Papercuts signalés')
    expect(t).not.toContain('Critères :')
    expect(t).not.toContain('Durée :')
    expect(t).toContain('### Fait\n\n- a.ts')
  })

  test('filet sans noter : tag flow/auto, que du calculé (ni déclaré, ni décisions, ni pièges)', () => {
    const t = renduNoteFlow(entree({ declare: undefined, porte: undefined }), index)
    expect(t).toContain('tags: [revo-flow, flow, flow/auto, projet/Router]')
    expect(t).toContain('verdict: sans porte')
    expect(t).toContain('- Porte de vérification : sans porte')
    expect(t).toContain('- hooks/coffre-note.ts')
    expect(t).not.toContain('Déclaré')
    expect(t).not.toContain('### Décisions')
    expect(t).not.toContain('### Pièges')
    expect(t).not.toContain('La note de flow est écrite')
  })

  test('liens : projet par alias, notes résolues ou en texte, fiches du cache en texte sauf note du même nom, hub toujours lié', () => {
    const liens = sectionDe(renduNoteFlow(entree(), index), '## Liens')
    expect(liens).toContain('- Projet : [[router_app|Router]]')
    expect(liens).toContain('- Notes du coffre utilisées : [[Pièges du mod revo-flow]], Note disparue')
    expect(liens).toContain('- Fiches du cache touchées : [[coffre-obsidian]], fiche cache « rapport-flow »')
    expect(liens).toContain('- Tous les flows : [[' + HUB_FLOWS + ']]')
  })

  test('tout lien wiki écrit se résout : un lien de noter vers une note absente devient du texte, par alias il vise la note', () => {
    const t = renduNoteFlow(entree({ declare: { decisions: ['voir [[Absente|le texte]] et [[Inconnue]]'], pieges: ['[[pieges mod]]'], liens: ['Autre absente'] } }), index)
    expect(t).toContain('- voir le texte et Inconnue')
    expect(t).toContain('- [[Pièges du mod revo-flow|pieges mod]]')
    const noms = new Set([...index.notes.map(n => n.nom), HUB_FLOWS])
    for (const m of t.matchAll(/\[\[([^\]|#]*)/g)) expect(noms.has(m[1]!)).toBe(true)
  })

  test('sans index (coffre vide) : seul le hub reste lié, le projet sans note disparaît', () => {
    const t = renduNoteFlow(entree(), undefined)
    expect([...t.matchAll(/\[\[([^\]]*)\]\]/g)].map(m => m[1])).toEqual([HUB_FLOWS])
    expect(t).not.toContain('Projet :')
  })

  test('secrets masqués partout dans la note, frontmatter compris ; pas de bloc de code', () => {
    const t = renduNoteFlow(
      entree({
        titre: 'Rotation de la clé ' + ['sk-ant-', 'api03-AbCdEf123456'].join(''),
        branche: 'feat/prenom@exemple.fr',
        declare: { resume: 'Écrire à prenom@exemple.fr', decisions: ['password = hunter2'], pieges: ['avant ' + FENCE + 'ts\nconst x = 1\n' + FENCE + ' après'] },
      }),
      index,
    )
    expect(t).not.toContain('sk-ant-api03')
    expect(t).not.toContain('prenom@exemple.fr')
    expect(t).not.toContain('hunter2')
    expect(t).toContain('password = [masqué]')
    expect(t).not.toContain('const x')
    expect(t).toContain('- avant après')
  })

  test('valeurs YAML sûres et listes bornées', () => {
    const fichiers = Array.from({ length: FICHIERS_MAX + 5 }, (_, i) => 'f' + i + '.ts')
    const t = renduNoteFlow(entree({ projet: 'Mon projet: v2', fichiers }), index)
    expect(t).toContain('projet: "Mon projet: v2"\n')
    expect(t).toContain('tags: [revo-flow, flow, projet/Mon-projet-v2]')
    expect(t).toContain('- … et 5 autres')
    expect(t).not.toContain('- f' + FICHIERS_MAX + '.ts')
  })

  test('verdictNote : les états de la porte', () => {
    expect(verdictNote('verifie')).toBe('vérifié')
    expect(verdictNote('non-verifie')).toBe('non vérifié')
    expect(verdictNote('erreur')).toBe('non vérifié')
    expect(verdictNote('observe')).toBe('observé')
    expect(verdictNote('off')).toBe('sans porte')
    expect(verdictNote(undefined)).toBe('sans porte')
    expect(verdictNote('constructor')).toBe('sans porte')
    // v3.14 : une porte verte qui n'a rien vu.
    expect(verdictNote('aveugle')).toBe('porte aveugle')
    expect(verdictNote('rien')).toBe('rien à vérifier')
    expect(renduNoteFlow(entree({ porte: 'aveugle' }), index)).toContain('Porte de vérification : non vérifié : porte aveugle')
  })
})

describe('nomNoteFlow', () => {
  test('« AAAA-MM-JJ titre.md »', () => {
    expect(nomNoteFlow('2026-11-29', 'Note de flow')).toBe('2026-11-29 Note de flow.md')
  })
  test('sans les caractères interdits par Obsidian et Windows, ni point ou espace aux bords', () => {
    expect(nomNoteFlow('2026-11-29', 'Coffre: a/b\\c *?"<>|#^[x]. ')).toBe('2026-11-29 Coffre a b c x.md')
    expect(nomNoteFlow('2026-11-29', ' ... ')).toBe('2026-11-29 flow.md')
  })
  test('unique : suffixes (2), (3) face aux noms existants, sans casse ni accents, avec ou sans dossier et .md', () => {
    const existants = ['2026-11-29 Note.md', 'revo-flow/Flows/2026-11-29 note (2).md', '2026-11-29 NOTE (3)']
    expect(nomNoteFlow('2026-11-29', 'Note', existants)).toBe('2026-11-29 Note (4).md')
    expect(nomNoteFlow('2026-11-29', 'Note', ['2026-11-29 Note'])).toBe('2026-11-29 Note (2).md')
    expect(nomNoteFlow('2026-11-29', 'Été', ['2026-11-29 ete.md'])).toBe('2026-11-29 Été (2).md')
    expect(nomNoteFlow('2026-11-29', 'Note', ['C:\\Coffre\\2026-11-29 Note.md'])).toBe('2026-11-29 Note (2).md')
  })
  test('un secret dans le titre ne finit pas dans le nom du fichier', () => {
    expect(nomNoteFlow('2026-11-29', 'clé ' + ['sk-ant-', 'api03-abcdefghijk'].join(''))).toBe('2026-11-29 clé masqué.md')
  })
})

describe('resoudreLiens', () => {
  test('un lien qui se résout reste ; par alias il vise la note ; sinon il devient son texte', () => {
    expect(resoudreLiens('[[router_app]] [[ROUTER_APP|R]]', index)).toBe('[[router_app]] [[ROUTER_APP|R]]')
    expect(resoudreLiens('![[Router#Titre]] [[pieges mod]]', index)).toBe('![[router_app#Titre|Router]] [[Pièges du mod revo-flow|pieges mod]]')
    expect(resoudreLiens('[[x/y/Inconnue.md#h]] et [[Absente|texte affiché]]', index)).toBe('Inconnue et texte affiché')
    expect(resoudreLiens('[[pieges du mod revo-flow]]', index)).toBe('[[pieges du mod revo-flow]]')
  })
  test('presents : les notes écrites en même temps se résolvent ; sans index, rien ne se résout', () => {
    expect(resoudreLiens('[[' + HUB_FLOWS + ']]', undefined, [HUB_FLOWS])).toBe('[[' + HUB_FLOWS + ']]')
    expect(resoudreLiens('[[router_app]]', undefined)).toBe('router_app')
    expect(resoudreLiens(undefined as unknown as string, index)).toBe('')
  })
})

describe('majHubFlows', () => {
  test('créé au premier flow, puis complété en tête de liste, sans doublon', () => {
    const h1 = majHubFlows(undefined, '2026-11-29', { nom: '2026-11-29 A.md', porte: 'verifie' })
    expect(h1.startsWith('---\ntype: hub\n')).toBe(true)
    expect(h1).toContain('# ' + HUB_FLOWS + '\n')
    expect(h1).toContain('- [[2026-11-29 A]] · vérifié\n')
    const h2 = majHubFlows(h1, '2026-11-30', { nom: '2026-11-30 B', porte: 'off' })
    expect(h2).toContain('maj: 2026-11-30\n')
    expect(h2).toContain('- [[2026-11-30 B]] · sans porte\n- [[2026-11-29 A]] · vérifié\n')
    expect(majHubFlows(h2, '2026-12-01', { nom: '2026-11-29 A.md', porte: 'verifie' })).toBe(h2)
    expect(majHubFlows('', '2026-11-29', { nom: 'X' })).toContain('- [[X]] · sans porte')
  })
  test('un hub retouché à la main garde son texte et ses fins de ligne ; sans liste, la ligne va à la fin', () => {
    const crlf = '# Flows revo-flow\r\n\r\nMes flows.\r\n\r\n- [[Ancien]] · vérifié\r\n'
    expect(majHubFlows(crlf, '2026-11-29', { nom: 'Neuf' })).toBe('# Flows revo-flow\r\n\r\nMes flows.\r\n\r\n- [[Neuf]] · sans porte\r\n- [[Ancien]] · vérifié\r\n')
    expect(majHubFlows('# Flows revo-flow\n\nRien encore.\n', '2026-11-29', { nom: 'Neuf' })).toBe('# Flows revo-flow\n\nRien encore.\n- [[Neuf]] · sans porte\n')
  })
  test('la ligne du hub passe au masque', () => {
    expect(majHubFlows(undefined, '2026-11-29', { nom: '2026-11-29 prenom@exemple.fr' })).not.toContain('prenom@exemple.fr')
  })
})

describe('lisNoter', () => {
  test('textes rognés, listes en tableau ou une ligne par point, le reste ignoré', () => {
    expect(lisNoter({ resume: ' x ', fait: '- a\n- b', decisions: [1, 'd'], pieges: [], autre: 3 })).toEqual({ resume: 'x', fait: ['a', 'b'], decisions: ['d'] })
    expect(lisNoter(undefined)).toEqual({})
    expect(lisNoter({ liens: ['Router', ''] })).toEqual({ liens: ['Router'] })
  })
})

describe('renduNoteFlow : fichiers selon git', () => {
  test('les fichiers vus par git seul sont marqués « hors outils », la mention suit la liste', () => {
    const t = renduNoteFlow(entree({ fichiers: ['a.ts', 'gen.ts', 'fmt.ts'], horsOutils: ['gen.ts', 'fmt.ts'], fichiersMention: '1 fichier marqué par les outils mais identique au départ selon git, non listé' }), index)
    expect(sectionDe(t, '### Fichiers modifiés')).toContain('- a.ts\n- gen.ts (hors outils)\n- fmt.ts (hors outils)\n\n*1 fichier marqué par les outils mais identique au départ selon git, non listé*\n')
  })

  test('git indisponible : la liste des outils et la mention ; une liste vide garde sa mention', () => {
    expect(sectionDe(renduNoteFlow(entree({ fichiersMention: 'liste des outils : git indisponible' }), index), '### Fichiers modifiés')).toContain('- hooks/secrets.ts\n\n*liste des outils : git indisponible*\n')
    const vide = renduNoteFlow(entree({ fichiers: [], fichiersMention: '2 fichiers marqués par les outils mais identiques au départ selon git, non listés' }), index)
    expect(sectionDe(vide, '### Fichiers modifiés')).toContain('\n*2 fichiers marqués')
    // La mention est une ligne à part, pas un fichier de la liste.
    expect(sectionDe(vide, '### Fichiers modifiés')).not.toContain('- *')
    expect(renduNoteFlow(entree({ fichiers: [] }), index)).not.toContain('### Fichiers modifiés')
  })
})
