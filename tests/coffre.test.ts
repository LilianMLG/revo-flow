import { describe, expect, test } from 'claude-code/testing'

import {
  BRIEF_TOKENS,
  COFFRE_NOTES_MAX,
  COFFRE_NOTE_OCTETS_MAX,
  COFFRE_PARCOURS_MS,
  EXTRAIT_TOKENS,
  LIRE_TOKENS,
  briefCoffre,
  buildCoffreIndex,
  chercherTexte,
  coffreActif,
  coffreOptions,
  decoupeParties,
  dossierModeles,
  estExclu,
  extraitAgent,
  lireTexte,
  noteExclue,
  noteSummary,
  parseNote,
  resoudreCoffres,
  searchCoffre,
  trouveNote,
  wikiLinks,
  type CoffreTrouve,
} from '../hooks/coffre'
import { tokensOf } from '../hooks/cache/graph'
import { normalizePath } from '../hooks/cache/store'
import type { CoffreNote, CoffreRecherche } from '../types/coffre'
import { OSES, WINDOWS, native } from './helpers/os'

// Les coffres sont des chaînes : aucun disque. Les chemins de lecteur Windows et de macOS se testent sur n'importe quelle machine.

const FENCE = '```'
const BOM = String.fromCharCode(0xfeff)
const ACCENT_GRAVE = String.fromCharCode(0x300)

/** Une note lue par parseNote ; une note exclue casse le test. */
const note = (chemin: string, texte: string): CoffreNote => {
  const n = parseNote(chemin, texte)
  if (!n) throw new Error('note exclue : ' + chemin)
  return n
}
const index = (...notes: CoffreNote[]) => buildCoffreIndex('Coffre', '/coffre', notes, false)
const noms = (r: CoffreRecherche) => r.hits.map(h => h.note.nom)
const raisonDe = (r: CoffreRecherche, nom: string) => r.hits.find(h => h.note.nom === nom)?.raison
const scoreDe = (r: CoffreRecherche, nom: string) => r.hits.find(h => h.note.nom === nom)?.score ?? 0

// ── US 1 : réglages ──────────────────────────────────────────────────────

describe('coffreOptions', () => {
  test('option absente ou vide : aucun chemin, donc aucune intégration ; les autres réglages ont leur défaut', () => {
    const defaut = { chemins: [], ecriture: true, dossier: 'revo-flow/Flows', exclus: [] }
    expect(coffreOptions({})).toEqual(defaut)
    expect(coffreOptions({ coffre: '', coffreEcriture: true, coffreDossier: '', coffreExclus: '' })).toEqual(defaut)
    expect(coffreOptions({ coffre: '  ;  ; ' }).chemins).toEqual([])
    expect(coffreOptions({ coffre: 42 }).chemins).toEqual([])
    for (const o of [null, undefined, 'x', 3]) expect(coffreOptions(o as unknown as Record<string, unknown>)).toEqual(defaut)
  })

  test('les chemins se coupent sur « ; » et pas sur « : » : une lettre de lecteur Windows reste entière', () => {
    expect(coffreOptions({ coffre: 'C:\\Users\\x\\Cerveau;D:\\Veille' }).chemins).toEqual(['C:\\Users\\x\\Cerveau', 'D:\\Veille'])
    expect(coffreOptions({ coffre: '~/Obsidian/Cerveau;/Users/x/Veille' }).chemins).toEqual(['~/Obsidian/Cerveau', '/Users/x/Veille'])
  })

  test('chemins rognés, sans vides ni doublons', () => {
    expect(coffreOptions({ coffre: ' ~/a ; ;~/b;~/a ;' }).chemins).toEqual(['~/a', '~/b'])
  })

  test('coffreEcriture : un booléen, ou son texte ; autre chose : oui', () => {
    expect(coffreOptions({ coffreEcriture: false }).ecriture).toBe(false)
    expect(coffreOptions({ coffreEcriture: 'false' }).ecriture).toBe(false)
    expect(coffreOptions({ coffreEcriture: 'Non' }).ecriture).toBe(false)
    expect(coffreOptions({ coffreEcriture: true }).ecriture).toBe(true)
    expect(coffreOptions({ coffreEcriture: 'oui' }).ecriture).toBe(true)
    expect(coffreOptions({ coffreEcriture: 'peut-être' }).ecriture).toBe(true)
    expect(coffreOptions({ coffreEcriture: 7 }).ecriture).toBe(true)
  })

  test('coffreDossier : relatif au coffre ; vide, absolu ou qui en sort : revo-flow/Flows', () => {
    expect(coffreOptions({ coffreDossier: 'Journal/Flows' }).dossier).toBe('Journal/Flows')
    expect(coffreOptions({ coffreDossier: ' Journal\\Flows\\ ' }).dossier).toBe('Journal/Flows')
    for (const d of ['', '   ', '/etc', 'C:\\Windows', '../hors', 'a/../../b', 12]) expect(coffreOptions({ coffreDossier: d }).dossier).toBe('revo-flow/Flows')
  })

  test('coffreExclus : « ; », rognés, sans doublons', () => {
    expect(coffreOptions({ coffreExclus: 'Archives; Perso/Secret ;Archives' }).exclus).toEqual(['Archives', 'Perso/Secret'])
  })

  test('les constantes du coffre', () => {
    expect(COFFRE_NOTES_MAX).toBe(3000)
    expect(COFFRE_NOTE_OCTETS_MAX).toBe(256 * 1024)
    expect(COFFRE_PARCOURS_MS).toBe(2000)
    expect(BRIEF_TOKENS).toBe(800)
    expect(EXTRAIT_TOKENS).toBe(300)
    expect(LIRE_TOKENS).toBe(2000)
  })
})

for (const os of OSES) {
  describe('resoudreCoffres (' + os.nom + ')', () => {
    const home = os.home
    const h = normalizePath(home)

    test('« ~/ » et « ~\\ » sont développés, les barres normalisées, la barre finale retirée', () => {
      const r = resoudreCoffres(['~/Obsidian/Cerveau', '~\\Obsidian\\Veille\\', '~/Obsidian/Cerveau/'], home)
      expect(r.ok).toEqual([h + '/Obsidian/Cerveau', h + '/Obsidian/Veille'])
      expect(r.refuses).toEqual([])
    })

    test('un chemin absolu de la machine passe, quelle que soit sa forme', () => {
      const r = resoudreCoffres([native(os, 'Vault'), native(os, 'Vault') + os.sep], home)
      expect(r.ok).toEqual([h + '/Vault'])
    })

    test('le dossier personnel est refusé, sous toutes ses formes', () => {
      for (const c of [home, home + os.sep, '~', '~/', '~\\']) {
        const r = resoudreCoffres([c], home)
        expect(r.ok).toEqual([])
        expect(r.refuses.length).toBe(1)
        expect(r.refuses[0]!.chemin).toBe(c)
        expect(r.refuses[0]!.raison.startsWith('dossier personnel')).toBe(true)
      }
      if (os === WINDOWS) expect(resoudreCoffres([home.toLowerCase()], home).ok).toEqual([])
    })

    test('la racine du disque est refusée : « / », « C: », « C:/ », « C:\\ », la racine d’un partage UNC', () => {
      for (const c of ['/', 'C:', 'C:/', 'C:\\', 'D:\\', '\\\\serveur', '\\\\serveur\\partage', '//serveur/partage']) {
        const r = resoudreCoffres([c], home)
        expect(r.ok).toEqual([])
        expect(r.refuses[0]!.raison.startsWith('racine du disque')).toBe(true)
      }
    })

    test('un dossier d’un partage UNC passe, ses deux barres de tête gardées', () => {
      expect(resoudreCoffres(['\\\\serveur\\partage\\Vault'], home).ok).toEqual(['//serveur/partage/Vault'])
    })

    test('un chemin non absolu est refusé : il dépendrait du dossier courant', () => {
      const r = resoudreCoffres(['Obsidian/Cerveau', '.', ''], home)
      expect(r.ok).toEqual([])
      expect(r.refuses.map(x => x.raison)).toEqual(['chemin non absolu', 'chemin non absolu', 'chemin non absolu'])
    })

    test('sans dossier personnel connu, « ~ » est refusé et le reste passe', () => {
      const r = resoudreCoffres(['~/Obsidian', native(os, 'Vault')], undefined)
      expect(r.ok).toEqual([h + '/Vault'])
      expect(r.refuses.length).toBe(1)
      expect(r.refuses[0]!.raison.startsWith('dossier personnel inconnu')).toBe(true)
    })

    test('les refus n’empêchent pas les bons chemins, et la liste vide donne deux listes vides', () => {
      const r = resoudreCoffres(['/', '~/Obsidian/Cerveau', '~'], home)
      expect(r.ok).toEqual([h + '/Obsidian/Cerveau'])
      expect(r.refuses.length).toBe(2)
      expect(resoudreCoffres([], home)).toEqual({ ok: [], refuses: [] })
    })
  })
}

// ── US 2 : exclusions ────────────────────────────────────────────────────

describe('estExclu', () => {
  test('.obsidian, .trash, .git et node_modules sont exclus à toute profondeur', () => {
    for (const d of ['.obsidian', '.trash', '.git', 'node_modules']) {
      expect(estExclu(d + '/x.md', [])).toBe(true)
      expect(estExclu('a/b/' + d + '/x/y.md', [])).toBe(true)
    }
    expect(estExclu('Notes/Idée.md', [])).toBe(false)
    expect(estExclu('Notes/obsidian.md', [])).toBe(false)
  })

  test('le dossier de modèles est exclu, sans casse ni accents décomposés', () => {
    expect(estExclu('Modèles/Flow.md', [], 'Modèles')).toBe(true)
    expect(estExclu('modèles/Flow.md', [], 'MODÈLES')).toBe(true)
    expect(estExclu('Mode' + ACCENT_GRAVE + 'les/Flow.md', [], 'Modèles')).toBe(true)
    expect(estExclu('Meta/Templates/Flow.md', [], 'Meta/Templates')).toBe(true)
    expect(estExclu('Meta/Autre.md', [], 'Meta/Templates')).toBe(false)
    expect(estExclu('Notes/Flow.md', [], undefined)).toBe(false)
    expect(estExclu('Notes/Flow.md', [], '')).toBe(false)
  })

  test('les exclus du réglage : par segment de dossier, sans casse, relatifs au coffre', () => {
    const exclus = ['Archives', 'Perso/Secret']
    expect(estExclu('Archives/a.md', exclus)).toBe(true)
    expect(estExclu('archives/vieux/a.md', exclus)).toBe(true)
    expect(estExclu('Perso/Secret/a.md', exclus)).toBe(true)
    expect(estExclu('Perso\\Secret\\a.md', exclus)).toBe(true)
    expect(estExclu('Archives 2020/a.md', exclus)).toBe(false)
    expect(estExclu('Perso/Public/a.md', exclus)).toBe(false)
    expect(estExclu('Projets/Archives/a.md', exclus)).toBe(false)
  })

  test('une entrée vide ou une liste absente n’exclut rien', () => {
    expect(estExclu('a.md', [''])).toBe(false)
    expect(estExclu('a.md', ['  ', '.'])).toBe(false)
    expect(estExclu('a.md', undefined as unknown as string[])).toBe(false)
  })
})

describe('dossierModeles', () => {
  test('la clé folder de templates.json', () => {
    expect(dossierModeles('{"folder":"Modèles"}')).toBe('Modèles')
    expect(dossierModeles('{ "folder": " Meta\\\\Templates/ " }')).toBe('Meta/Templates')
  })

  test('absent, vide ou illisible : undefined', () => {
    for (const j of [undefined, '', '{}', '{"folder":""}', '{"folder":"."}', '{"folder":3}', 'pas du json', 'null', '[]', '42']) expect(dossierModeles(j)).toBe(undefined)
  })
})

// ── US 2 : parseNote ─────────────────────────────────────────────────────

describe('parseNote : nom, alias, type, tags', () => {
  test('le nom est le fichier sans .md ; le chemin est normalisé en « / »', () => {
    const n = note('Dossier/Sous dossier/Ma note.md', 'Texte.')
    expect(n.nom).toBe('Ma note')
    expect(n.chemin).toBe('Dossier/Sous dossier/Ma note.md')
    expect(note('Dossier\\Autre.md', 'x').chemin).toBe('Dossier/Autre.md')
    expect(note('Racine.MD', 'x').nom).toBe('Racine')
  })

  test('aliases : liste « - x », liste « [a, b] », ou une valeur seule ; clé « alias » acceptée', () => {
    expect(note('a.md', '---\naliases:\n  - Un\n  - "Deux mots"\n---\nx').aliases).toEqual(['Un', 'Deux mots'])
    expect(note('a.md', '---\naliases: [Un, Deux]\n---\nx').aliases).toEqual(['Un', 'Deux'])
    expect(note('a.md', '---\naliases: Seul\n---\nx').aliases).toEqual(['Seul'])
    expect(note('a.md', '---\naliases:\n- Collé\n---\nx').aliases).toEqual(['Collé'])
    expect(note('a.md', '---\nalias: Singulier\n---\nx').aliases).toEqual(['Singulier'])
    expect(note('a.md', 'x').aliases).toEqual([])
  })

  test('type : le scalaire du frontmatter, absent sinon', () => {
    expect(note('a.md', '---\ntype: decision\n---\nx').type).toBe('decision')
    expect(note('a.md', '---\ntype: "hub"\n---\nx').type).toBe('hub')
    expect(note('a.md', 'x').type).toBe(undefined)
  })

  test('tags du frontmatter : liste, crochets, texte séparé par des virgules ou des espaces, « # » retiré', () => {
    expect(note('a.md', '---\ntags:\n  - un\n  - "#deux"\n---\nx').tags).toEqual(['un', 'deux'])
    expect(note('a.md', '---\ntags: [un, deux]\n---\nx').tags).toEqual(['un', 'deux'])
    expect(note('a.md', '---\ntags: un, deux\n---\nx').tags).toEqual(['un', 'deux'])
    expect(note('a.md', '---\ntags: un deux\n---\nx').tags).toEqual(['un', 'deux'])
  })

  test('#tags du corps : ni dans le code, ni dans les titres, ni les nombres, ni les ancres ; fusionnés sans doublon avec le frontmatter', () => {
    const texte = [
      '---',
      'tags: [router]',
      '---',
      '# Titre #pasuntag',
      'Du texte #api et #router/gps, puis #router.',
      'Un numéro #123 et une ancre http://x.fr/page#ancre ou [[Note#Section]].',
      'Du code en ligne `#code` ne compte pas.',
      FENCE,
      '#dans-un-bloc',
      FENCE,
      '#fin',
    ].join('\n')
    expect(note('a.md', texte).tags).toEqual(['router', 'api', 'router/gps', 'fin'])
  })
})

describe('parseNote : résumé, titres, corps', () => {
  test('la description du frontmatter fait le résumé', () => {
    expect(note('a.md', '---\ndescription: Ce que fait la note.\n---\nAutre texte. Et plus.').resume).toBe('Ce que fait la note.')
    expect(note('a.md', '---\ndescription: >\n  Une description\n  sur deux lignes.\n---\nx').resume).toBe('Une description sur deux lignes.')
  })

  test('sans description : la première phrase du premier paragraphe, sans titre, callout, tableau ni mise en forme', () => {
    const texte = '# Titre\n\n> [!info] encart\n| a | b |\n\n**Router** est un [GPS](http://x.fr) pour [[Poids lourds|camions]]. Seconde phrase.\n\nAutre paragraphe.'
    expect(note('a.md', texte).resume).toBe('Router est un GPS pour camions.')
    expect(note('a.md', 'Une phrase sans point final\nqui continue ici').resume).toBe('Une phrase sans point final qui continue ici')
    expect(note('a.md', '- un point de liste. Suite.').resume).toBe('un point de liste.')
    expect(note('a.md', '# Rien que des titres').resume).toBe('')
  })

  test('le résumé tient en 120 caractères, coupé sur une fin de mot avec « … »', () => {
    const long = 'mot '.repeat(60).trim()
    const r = note('a.md', long).resume
    expect(r.length <= 120).toBe(true)
    expect(r.endsWith('…')).toBe(true)
    expect(r.includes('mot…')).toBe(true)
    const d = note('a.md', '---\ndescription: ' + 'x'.repeat(300) + '\n---\n').resume
    expect(d.length).toBe(120)
    expect(noteSummary(undefined, '')).toBe('')
    expect(noteSummary('  court   et   net ', 'ignoré')).toBe('court et net')
  })

  test('titres : tous les niveaux, hors code, sans les # de fermeture', () => {
    const texte = '# Un\ntexte\n## Deux ##\n### Trois\n' + FENCE + '\n# pas un titre\n' + FENCE + '\n#tag pas un titre'
    expect(note('a.md', texte).titres).toEqual(['Un', 'Deux', 'Trois'])
  })

  test('le corps est le texte sans frontmatter ; CRLF, BOM et frontmatter non fermé sont tolérés', () => {
    expect(note('a.md', '---\ntype: x\n---\nCorps ici\nsuite').corps).toBe('Corps ici\nsuite')
    expect(note('a.md', '---\r\ntype: x\r\n---\r\nCorps\r\nWindows\r\n').corps).toBe('Corps\nWindows')
    expect(note('a.md', BOM + '---\ntype: x\n---\nAvec BOM').type).toBe('x')
    const ouvert = note('a.md', '---\ntype: x\nCorps sans fermeture')
    expect(ouvert.type).toBe(undefined)
    expect(ouvert.corps.startsWith('---')).toBe(true)
  })
})

describe('wikiLinks', () => {
  test('chaque forme de lien donne le nom cible seul', () => {
    expect(wikiLinks('[[Nom]]')).toEqual(['Nom'])
    expect(wikiLinks('[[Nom|texte affiché]]')).toEqual(['Nom'])
    expect(wikiLinks('[[Nom#Titre]]')).toEqual(['Nom'])
    expect(wikiLinks('[[Nom#Titre|texte]]')).toEqual(['Nom'])
    expect(wikiLinks('![[Nom]]')).toEqual(['Nom'])
    expect(wikiLinks('![[Nom#Titre|300]]')).toEqual(['Nom'])
    expect(wikiLinks('[[Nom^bloc]]')).toEqual(['Nom'])
  })

  test('un chemin donne son dernier segment ; .md est retiré ; la barre d’un tableau est tolérée', () => {
    expect(wikiLinks('[[Dossier/Sous/Nom]]')).toEqual(['Nom'])
    expect(wikiLinks('[[Dossier\\Nom.md]]')).toEqual(['Nom'])
    expect(wikiLinks('| [[Nom\\|texte]] |')).toEqual(['Nom'])
  })

  test('dédoublonné (sans casse), dans l’ordre ; les liens vides ou vers la note même sont ignorés', () => {
    expect(wikiLinks('[[B]] puis [[A]], [[b|autre]], [[B#t]], [[#ici]], [[]], [ [x] ]')).toEqual(['B', 'A'])
    expect(wikiLinks('rien')).toEqual([])
    expect(wikiLinks(undefined as unknown as string)).toEqual([])
  })

  test('parseNote : liens du corps et du frontmatter, jamais ceux du code', () => {
    const texte = '---\nup: "[[Parent]]"\n---\nVoir [[A]] et ![[B]].\n' + FENCE + '\n[[Code]]\n' + FENCE + '\nEn ligne `[[Inline]]` et [[C|texte]].'
    expect(note('a.md', texte).liens).toEqual(['Parent', 'A', 'B', 'C'])
  })
})

describe('parseNote : exclusions et épinglage', () => {
  test('« revo-flow: non » : la note est exclue, sous toutes ses écritures', () => {
    for (const v of ['non', 'Non', '"non"', 'no', 'false', 'off']) expect(parseNote('a.md', '---\nrevo-flow: ' + v + '\n---\nSecret')).toBe(undefined)
  })

  test('tag « prive » exclut : dans le frontmatter, dans le corps, avec accent ou majuscule, en sous-tag', () => {
    expect(parseNote('a.md', '---\ntags: [prive]\n---\nx')).toBe(undefined)
    expect(parseNote('a.md', '---\ntags:\n  - Privé\n---\nx')).toBe(undefined)
    expect(parseNote('a.md', '---\ntags: "#prive"\n---\nx')).toBe(undefined)
    expect(parseNote('a.md', 'Du texte\n#prive\n')).toBe(undefined)
    expect(parseNote('a.md', 'Du texte #prive/banque')).toBe(undefined)
    expect(note('a.md', 'Du texte #privee').tags).toEqual(['privee'])
    expect(note('a.md', 'Du `#prive` en code').tags).toEqual([])
  })

  test('« revo-flow: toujours » épingle la note ; sans la clé ou avec une autre valeur, pas d’épingle', () => {
    expect(note('a.md', '---\nrevo-flow: toujours\n---\nx').epingle).toBe('toujours')
    expect(note('a.md', '---\nrevo-flow: Toujours\n---\nx').epingle).toBe('toujours')
    expect(note('a.md', '---\nrevo-flow: oui\n---\nx').epingle).toBe(undefined)
    expect(note('a.md', 'x').epingle).toBe(undefined)
  })

  test('un texte absent ou vide donne une note vide, sans lever', () => {
    const n = note('Vide.md', '')
    expect(n.nom).toBe('Vide')
    expect(n.resume).toBe('')
    expect(n.liens).toEqual([])
    expect(parseNote('x.md', undefined as unknown as string)?.corps).toBe('')
  })
})

// ── US 2 : l'index ───────────────────────────────────────────────────────

describe('buildCoffreIndex', () => {
  test('les rétroliens : nom → noms des notes qui la lient, sans casse, sans doublon, sans lien vers soi ni vers une note absente', () => {
    const idx = index(
      note('A.md', 'Voir [[B]] et [[b|encore]], et [[A]] et [[Fantôme]].'),
      note('Dossier/B.md', 'Retour à [[a]] ; aussi [[C]].'),
      note('C.md', 'Voir [[B#Titre]].'),
    )
    expect(idx.retroliens['B']).toEqual(['A', 'C'])
    expect(idx.retroliens['A']).toEqual(['B'])
    expect(idx.retroliens['C']).toEqual(['B'])
    expect(Object.keys(idx.retroliens).sort()).toEqual(['A', 'B', 'C'])
  })

  test('nom, racine et notes sont gardés ; tronque reprend ce que le parcours a dit', () => {
    const a = note('A.md', 'x')
    const idx = buildCoffreIndex('Cerveau', '/Users/x/Cerveau', [a], true)
    expect(idx.coffre).toBe('Cerveau')
    expect(idx.racine).toBe('/Users/x/Cerveau')
    expect(idx.notes).toEqual([a])
    expect(idx.tronque).toBe(true)
    expect(index(a).tronque).toBe(false)
    expect(index().retroliens).toEqual({})
  })

  test('au plus ' + COFFRE_NOTES_MAX + ' notes : le surplus est coupé et l’index est dit tronqué', () => {
    const notes = Array.from({ length: COFFRE_NOTES_MAX + 5 }, (_, i) => note('n' + i + '.md', 'x'))
    const idx = buildCoffreIndex('C', '/c', notes, false)
    expect(idx.notes.length).toBe(COFFRE_NOTES_MAX)
    expect(idx.tronque).toBe(true)
  })

  test('un nom comme « constructor » ou « __proto__ » ne casse rien', () => {
    const idx = index(note('constructor.md', 'Voir [[__proto__]].'), note('__proto__.md', 'Voir [[constructor]].'))
    expect(idx.retroliens['constructor']).toEqual(['__proto__'])
    expect(searchCoffre(idx, 'constructor').hits.length >= 0).toBe(true)
  })
})

// ── US 3 : la recherche ──────────────────────────────────────────────────

/** Des notes sans rapport avec la demande : elles donnent un poids aux mots rares. */
const bruit = (n: number) => Array.from({ length: n }, (_, i) => note('Bruit/Divers ' + i + '.md', 'Un texte sans rapport numéro ' + i + ' sur la météo.'))

describe('searchCoffre : mots-clés', () => {
  test('la note dont le nom porte le mot de la demande sort première, avec la raison « nom »', () => {
    const idx = index(
      note('Paiement.md', 'Le paiement suit la facturation. La facturation arrive après la commande.'),
      note('Facturation.md', 'Comment émettre une facture.'),
      note('Livraison.md', 'Les colis partent le lundi.'),
      ...bruit(4),
    )
    const r = searchCoffre(idx, 'facturation')
    expect(noms(r)[0]).toBe('Facturation')
    expect(r.hits[0]!.raison).toBe('nom')
    expect(noms(r).includes('Livraison')).toBe(false)
  })

  test('les poids : un alias passe devant tout, une mention dans le corps seul passe après un tag ou un titre', () => {
    const idx = index(
      note('Corps.md', 'Le sujet zèbre est traité ici.'),
      note('Titre.md', '# Le zèbre\nUn texte.'),
      note('Alias.md', '---\naliases: [zèbre]\n---\nUn texte.'),
      note('Tag.md', '---\ntags: [zèbre]\n---\nUn texte.'),
      ...bruit(4),
    )
    const r = searchCoffre(idx, 'zèbre')
    expect(noms(r)[0]).toBe('Alias')
    expect(noms(r)[3]).toBe('Corps')
    expect(r.hits.map(h => h.raison).sort()).toEqual(['alias', 'contenu', 'tag', 'titre'])
    expect(scoreDe(r, 'Tag') > scoreDe(r, 'Corps')).toBe(true)
    expect(scoreDe(r, 'Titre') > scoreDe(r, 'Corps')).toBe(true)
  })

  test('accents, majuscules et pluriels sont ignorés', () => {
    const idx = index(note('Réservation.md', 'Les clients réservent une table.'), note('Stock.md', 'Inventaire du magasin.'), ...bruit(3))
    for (const d of ['reservation', 'RÉSERVATIONS', 'Réservations', 'réservation']) {
      const r = searchCoffre(idx, d)
      expect(noms(r)).toEqual(['Réservation'])
    }
    expect(searchCoffre(idx, 'inventaires').hits[0]!.note.nom).toBe('Stock')
  })

  test('seuil : une note sous 35 % du meilleur score n’est pas servie', () => {
    const idx = index(note('Tarifs.md', '# Tarifs\nLes tarifs.'), note('Longue.md', 'Une longue note qui parle de beaucoup de choses. '.repeat(30) + ' tarifs'), ...bruit(5))
    const r = searchCoffre(idx, 'tarifs')
    expect(noms(r)).toEqual(['Tarifs'])
  })

  test('six notes au plus, les mieux notées d’abord', () => {
    const idx = index(...Array.from({ length: 10 }, (_, i) => note('Carte ' + i + '.md', 'La carte du réseau.')), ...bruit(5))
    const r = searchCoffre(idx, 'carte')
    expect(r.hits.length).toBe(6)
    expect(searchCoffre(idx, 'carte', undefined, 3).hits.length).toBe(3)
    expect(searchCoffre(idx, 'carte', undefined, 0).hits.length).toBe(0)
    for (let i = 1; i < r.hits.length; i++) expect(r.hits[i - 1]!.score >= r.hits[i]!.score).toBe(true)
  })

  test('une demande sans mot utile ne sert rien ; un index vide non plus ; les conventions restent rendues', () => {
    const idx = index(note('A.md', 'Un texte.'), note('_Conventions.md', 'Écrire court.'))
    expect(searchCoffre(idx, '').hits).toEqual([])
    expect(searchCoffre(idx, 'le la les de').hits).toEqual([])
    expect(searchCoffre(idx, 'le la les de').conventions).toEqual(['Écrire court.'])
    expect(searchCoffre(index(), 'router')).toEqual({ hits: [], conventions: [] })
    expect(searchCoffre(idx, undefined as unknown as string).hits).toEqual([])
  })
})

describe('searchCoffre : liens', () => {
  const base = () => [
    note('Alpha.md', 'Les tarifs, les tarifs, toujours les tarifs. Voir [[Gamma]] et [[Delta]].'),
    note('Beta.md', 'Les tarifs en bref. Voir [[Gamma]].'),
    note('Gamma.md', 'Une note sur autre chose.'),
    note('Delta.md', 'Encore une note sur autre chose.'),
    ...bruit(5),
  ]

  test('un voisin lié par deux notes en tête remonte par le saut, avec « lien depuis » la note qui l’a le plus fait monter', () => {
    const r = searchCoffre(index(...base()), 'tarifs')
    expect(noms(r)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta'])
    expect(r.hits[2]!.raison).toBe('lien depuis Alpha')
  })

  test('un voisin d’un seul parent en tête remonte aussi : le lien l’exempte du seuil de 35 %, il reste trié par score', () => {
    const idx = index(note('Alpha.md', 'Les tarifs, toujours les tarifs. Voir [[Delta]].'), note('Delta.md', 'Une note sur autre chose.'), note('Epsilon.md', 'Une note sur autre chose.'), ...bruit(5))
    const r = searchCoffre(idx, 'tarifs')
    expect(noms(r)).toEqual(['Alpha', 'Delta'])
    expect(r.hits[1]!.raison).toBe('lien depuis Alpha')
    expect(r.hits[1]!.score < r.hits[0]!.score).toBe(true)
  })

  test('le saut reste dans le maximum de notes', () => {
    const voisins = Array.from({ length: 8 }, (_, i) => note('Voisin ' + i + '.md', 'Autre chose.'))
    const idx = index(note('Alpha.md', 'Les tarifs. ' + voisins.map(v => '[[' + v.nom + ']]').join(' ')), ...voisins, ...bruit(4))
    expect(searchCoffre(idx, 'tarifs').hits.length).toBe(6)
    expect(searchCoffre(idx, 'tarifs', undefined, 3).hits.length).toBe(3)
  })

  test('les rétroliens comptent aussi : une note qui lie deux notes en tête remonte', () => {
    const idx = index(note('Hors.md', 'Rien. [[Alpha]] [[Beta]]'), note('Alpha.md', 'Les tarifs, toujours les tarifs.'), note('Beta.md', 'Les tarifs.'), ...bruit(5))
    const r = searchCoffre(idx, 'tarifs')
    expect(raisonDe(r, 'Hors')).toBe('lien depuis Alpha')
  })

  test('à mots égaux, la note liée à une note en tête passe devant celle qui ne l’est pas', () => {
    const idx = index(
      note('Alpha.md', 'Les tarifs, les tarifs, toujours les tarifs. Voir [[Liée]].'),
      note('Isolée.md', 'Un mot sur les tarifs.'),
      note('Liée.md', 'Un mot sur les tarifs.'),
      ...bruit(5),
    )
    const r = searchCoffre(idx, 'tarifs')
    expect(noms(r)).toEqual(['Alpha', 'Liée', 'Isolée'])
    expect(scoreDe(r, 'Liée') > scoreDe(r, 'Isolée')).toBe(true)
  })
})

describe('searchCoffre : projet', () => {
  const sans = () => [note('Router.md', 'Le produit. Voir [[Zeta]].'), note('Zeta.md', 'Les cartes du réseau.'), note('Autre.md', 'Les cartes du réseau.'), ...bruit(4)]

  test('la note du projet double, ses liens aussi : la liée passe devant une note identique', () => {
    const idx = index(...sans())
    // Router lie Zeta : il remonte par le saut, mais après les deux notes qui portent le mot.
    const horsRouter = (r: CoffreRecherche) => noms(r).filter(n => n !== 'Router')
    expect(horsRouter(searchCoffre(idx, 'cartes'))).toEqual(['Autre', 'Zeta'])
    const r = searchCoffre(idx, 'cartes', { nom: 'Router' })
    expect(horsRouter(r)).toEqual(['Zeta', 'Autre'])
    expect(Math.round((scoreDe(r, 'Zeta') / scoreDe(r, 'Autre')) * 100)).toBe(200)
  })

  test('la note qui porte le nom du projet double, raison « projet »', () => {
    const idx = index(note('Router.md', 'Les cartes du réseau.'), note('Autre.md', 'Les cartes du réseau.'), ...bruit(4))
    const sansProjet = searchCoffre(idx, 'cartes')
    const r = searchCoffre(idx, 'cartes', { nom: 'router' })
    expect(Math.round((scoreDe(r, 'Router') / scoreDe(sansProjet, 'Router')) * 100)).toBe(200)
    expect(scoreDe(r, 'Autre')).toBe(scoreDe(sansProjet, 'Autre'))
    expect(raisonDe(r, 'Router')).toBe('projet')
    expect(noms(r)[0]).toBe('Router')
  })

  test('un alias du projet compte comme son nom ; sans correspondance, rien ne change', () => {
    const idx = index(note('Carnet.md', '---\naliases: [GPS Poids Lourds]\n---\nLes cartes du réseau.'), note('Autre.md', 'Les cartes du réseau.'), ...bruit(4))
    const r = searchCoffre(idx, 'cartes', { nom: 'router', aliases: ['gps poids-lourds'] })
    expect(raisonDe(r, 'Carnet')).toBe('projet')
    expect(searchCoffre(idx, 'cartes', { nom: 'inconnu' })).toEqual(searchCoffre(idx, 'cartes'))
    expect(searchCoffre(idx, 'cartes', { nom: '', aliases: [''] })).toEqual(searchCoffre(idx, 'cartes'))
  })
})

describe('searchCoffre : conventions, hubs, épinglées', () => {
  test('les notes de conventions sont jointes (3 premières lignes utiles) et jamais dans hits', () => {
    const idx = index(
      note('_Conventions.md', '---\ntype: regle\n---\n# Conventions\n\n---\nÉcrire en français.\n' + FENCE + '\nignoré\n' + FENCE + '\nPas de lien entre coffres.\n| tableau |\nNom du fichier : titre.\nQuatrième ligne.'),
      note('Guide.md', 'Guide de lecture.'),
      note('Charte.md', '---\ntype: conventions\n---\nLa charte maison.'),
      note('Tarifs.md', 'Les tarifs.'),
      ...bruit(4),
    )
    const r = searchCoffre(idx, 'tarifs conventions guide charte')
    // Dans l'ordre des chemins : Charte, Guide, _Conventions.
    expect(r.conventions).toEqual(['La charte maison.', 'Guide de lecture.', 'Écrire en français.', 'Pas de lien entre coffres.', 'Nom du fichier : titre.'])
    expect(noms(r)).toEqual(['Tarifs'])
  })

  test('un hub n’est jamais servi : « Accueil », type hub, ou 8 rétroliens', () => {
    const lecteurs = Array.from({ length: 8 }, (_, i) => note('Lecteur ' + i + '.md', 'Voir [[Carrefour]].'))
    const idx = index(
      note('Accueil.md', 'Les tarifs, tous les tarifs.'),
      note('Sommaire.md', '---\ntype: hub\n---\nLes tarifs, tous les tarifs.'),
      note('Carrefour.md', 'Les tarifs.'),
      note('Vrai.md', 'Les tarifs.'),
      ...lecteurs,
      ...bruit(4),
    )
    expect(idx.retroliens['Carrefour']!.length).toBe(8)
    const r = noms(searchCoffre(idx, 'tarifs'))
    expect(r.includes('Vrai')).toBe(true)
    for (const hub of ['Accueil', 'Sommaire', 'Carrefour']) expect(r.includes(hub)).toBe(false)
  })

  test('un hub compte pour le saut : ses voisins remontent', () => {
    const idx = index(
      note('Accueil.md', 'Les tarifs, tous les tarifs, partout les tarifs. [[Gamma]] [[Delta]]'),
      note('Beta.md', 'Un mot sur les tarifs.'),
      note('Gamma.md', 'Une note sur autre chose.'),
      note('Delta.md', 'Encore autre chose.'),
      note('Epsilon.md', 'Toujours autre chose.'),
      ...bruit(5),
    )
    const r = searchCoffre(idx, 'tarifs')
    expect(noms(r).includes('Accueil')).toBe(false)
    expect(raisonDe(r, 'Gamma')).toBe('lien depuis Accueil')
    expect(raisonDe(r, 'Delta')).toBe('lien depuis Accueil')
    expect(noms(r).includes('Epsilon')).toBe(false)
  })

  test('une note « revo-flow: toujours » est toujours servie, même sans rapport avec la demande', () => {
    const idx = index(note('Règles.md', '---\nrevo-flow: toujours\n---\nRien à voir.'), note('Tarifs.md', 'Les tarifs.'), ...bruit(4))
    const r = searchCoffre(idx, 'tarifs')
    expect(noms(r)).toEqual(['Tarifs', 'Règles'])
    expect(raisonDe(r, 'Règles')).toBe('épinglée')
    expect(noms(searchCoffre(idx, 'zzz inconnu'))).toEqual(['Règles'])
    expect(noms(searchCoffre(idx, ''))).toEqual(['Règles'])
  })

  test('les épinglées comptent dans le maximum, mais ne sont jamais écartées', () => {
    const epingles = [1, 2, 3].map(i => note('Fixe ' + i + '.md', '---\nrevo-flow: toujours\n---\nx'))
    const idx = index(...epingles, ...Array.from({ length: 8 }, (_, i) => note('Carte ' + i + '.md', 'La carte.')), ...bruit(5))
    const r = searchCoffre(idx, 'carte', undefined, 5)
    expect(r.hits.length).toBe(5)
    expect(noms(r).filter(n => n.startsWith('Fixe')).length).toBe(3)
    expect(searchCoffre(idx, 'carte', undefined, 2).hits.length).toBe(3)
  })

  test('une note de conventions épinglée reste dans conventions, jamais dans hits', () => {
    const idx = index(note('Conventions.md', '---\nrevo-flow: toujours\n---\nRègle un.'), note('Tarifs.md', 'Les tarifs.'), ...bruit(3))
    const r = searchCoffre(idx, 'tarifs')
    expect(noms(r)).toEqual(['Tarifs'])
    expect(r.conventions).toEqual(['Règle un.'])
  })

  test('l’index est réutilisable : deux recherches de suite donnent la même réponse', () => {
    const idx = index(note('Tarifs.md', 'Les tarifs.'), ...bruit(3))
    expect(searchCoffre(idx, 'tarifs')).toEqual(searchCoffre(idx, 'tarifs'))
  })
})

// ── US 4, 5, 6 : brief, extrait, chercher et lire ───────────────────────

const ident = (s: string) => s
const MASQUE_TEST = (s: string) => s.replace(/sk-ant-\w+/g, '[masqué]')
const trouve = (idx: ReturnType<typeof index>, demande: string, max?: number): CoffreTrouve[] => [{ index: idx, recherche: searchCoffre(idx, demande, undefined, max) }]

const coffreRouter = () =>
  index(
    note('Projets/Router.md', '---\ndescription: GPS poids lourds et communauté de chauffeurs.\n---\n# Router\nLe GPS poids lourds. Il évite les ponts bas et les rues étroites, avec une carte Mapbox et une communauté de chauffeurs.\n\n[[Supabase]]'),
    note('Tech/Supabase.md', 'Les règles Supabase : policies avec select, vues security_invoker. Clé sk-ant-abcdef123456.'),
    note('Cuisine/Tarte.md', 'Une tarte aux pommes.'),
    note('_Conventions.md', 'Écrire en français.\nUne note par décision.'),
  )

describe('briefCoffre', () => {
  test('notes qui ressortent, conventions, consigne de fin, premier paragraphe des meilleures, masque appliqué', () => {
    const t = briefCoffre(trouve(coffreRouter(), 'router supabase'), MASQUE_TEST)
    const lignes = t.split('\n')
    expect(lignes[0]).toBe('# Coffre « Coffre » (4 notes) : contexte humain (décisions, conventions), pas le code')
    expect(lignes[1]).toBe('Conventions du coffre : Écrire en français. · Une note par décision.')
    expect(t).toMatch(/^- Router \(Projets\/Router\.md\) : GPS poids lourds/m)
    expect(t).toMatch(/^ {2}Le GPS poids lourds\. Il évite les ponts bas/m)
    expect(t).not.toMatch(/Tarte/)
    expect(t).not.toMatch(/sk-ant-abcdef/)
    expect(t).toMatch(/\[masqué\]/)
    expect(lignes.at(-1)).toMatch(/^Creuse avec mcp__revo-flow__coffre \(chercher, lire\)\. Avant de conclure le flow : mcp__revo-flow__coffre action noter/)
  })

  test('rien ne ressort : une seule ligne, avec l’outil et la consigne de fin', () => {
    const t = briefCoffre(trouve(coffreRouter(), 'kubernetes'), ident)
    expect(t.split('\n').length).toBe(1)
    expect(t).toMatch(/^Coffre « Coffre » : rien ne ressort pour cette demande\. Creuse avec mcp__revo-flow__coffre .*action noter/)
  })

  test(`borné à ${BRIEF_TOKENS} tokens : les notes en trop tombent, en-tête et consigne restent`, () => {
    const long = 'Mot clé pont. ' + 'x'.repeat(2000)
    const notes = Array.from({ length: 8 }, (_, i) => note(`n${i}.md`, `---\ndescription: pont ${'d'.repeat(110)}\n---\n${long}`))
    const t = briefCoffre(trouve(index(...notes), 'pont'), ident)
    expect(tokensOf(t)).toBeLessThanOrEqual(BRIEF_TOKENS)
    expect(t).toMatch(/^# Coffre/)
    expect(t).toMatch(/action noter/)
    const petit = briefCoffre(trouve(index(...notes), 'pont'), ident, 60)
    expect(petit.split('\n').length).toBe(2)
  })
})

describe('extraitAgent', () => {
  test('la note dont la mission cite un mot, après un en-tête, masquée ; rien sinon', () => {
    const t = extraitAgent(trouve(coffreRouter(), 'Écrire les policies Supabase', 3), MASQUE_TEST)
    expect(t).toMatch(/^# Coffre « Coffre » : notes liées à ta mission/)
    expect(t).toMatch(/^- Supabase \(Tech\/Supabase\.md\)/m)
    expect(t).not.toMatch(/sk-ant-abcdef/)
    expect(t).toMatch(/action lire/)
    expect(extraitAgent(trouve(coffreRouter(), 'kubernetes helm', 3), ident)).toBe('')
  })

  test(`borné à ${EXTRAIT_TOKENS} tokens ; une note épinglée sans mot commun ou un simple voisin n'en est pas`, () => {
    const notes = Array.from({ length: 3 }, (_, i) => note(`p${i}.md`, `---\ndescription: pont ${'d'.repeat(115)}\n---\npont`))
    const t = extraitAgent(trouve(index(...notes), 'pont', 3), ident)
    expect(tokensOf(t)).toBeLessThanOrEqual(EXTRAIT_TOKENS)
    expect(extraitAgent(trouve(index(...notes), 'pont', 3), ident, 30)).toBe('')
    const epingle = index(note('Toujours.md', '---\nrevo-flow: toujours\n---\nRien à voir.'), note('A.md', 'Lien [[B]]'), note('B.md', 'pont'))
    const e = extraitAgent(trouve(epingle, 'pont', 3), ident)
    expect(e).toMatch(/- B \(B\.md\)/)
    expect(e).not.toMatch(/Toujours|- A /)
  })
})

describe('chercherTexte', () => {
  test('10 lignes au plus, une par note ; rien : une ligne qui le dit', () => {
    const notes = Array.from({ length: 14 }, (_, i) => note(`pont ${i}.md`, 'pont'))
    const t = chercherTexte(trouve(index(...notes), 'pont', 10), 'pont', ident)
    expect(t.split('\n').length).toBe(10)
    expect(t.split('\n')[0]).toMatch(/^- pont \d+ \(pont \d+\.md\) : pont · nom$/)
    expect(chercherTexte(trouve(index(...notes), 'kubernetes'), 'kubernetes', ident)).toBe('revo-flow coffre : aucune note pour « kubernetes ».')
  })
})

describe('lire : trouveNote, noteExclue, decoupeParties, lireTexte', () => {
  const idx = buildCoffreIndex('Cerveau', '/c', [note('Tech/Ponts bas.md', '---\naliases: [Ponts]\n---\nVoir [[Router]].'), note('Router.md', '[[Ponts bas]]')], false, ['Perso/Journal.md'])

  test('par chemin (avec ou sans .md), par nom, par alias, sans casse ni accents', () => {
    for (const d of ['Tech/Ponts bas.md', 'tech/ponts bas', './Tech/Ponts bas.md', 'ponts BAS', 'ponts']) expect(trouveNote([idx], d)?.note.nom).toBe('Ponts bas')
    expect(trouveNote([idx], 'Absente')).toBe(undefined)
  })

  test('exclue : revo-flow: non ou prive vue au chargement, chemin dans un dossier exclu ou de modèles', () => {
    expect(noteExclue(idx, 'Journal', [])).toBe(true)
    expect(noteExclue(idx, 'Perso/Journal.md', [])).toBe(true)
    expect(noteExclue(idx, 'Archives/vieux', ['Archives'])).toBe(true)
    expect(noteExclue(idx, 'Modèles/m.md', [], 'Modèles')).toBe(true)
    expect(noteExclue(idx, 'Ponts bas', ['Archives'])).toBe(false)
    expect(noteExclue(idx, 'vieux', ['Archives'])).toBe(false)
  })

  test('decoupeParties : coupe sur une fin de paragraphe, un paragraphe trop long coupé net', () => {
    expect(decoupeParties('aaa\n\nbbb\n\nccc', 8)).toEqual(['aaa\n\nbbb', 'ccc'])
    expect(decoupeParties('x'.repeat(10), 4)).toEqual(['xxxx', 'xxxx', 'xx'])
    expect(decoupeParties('', 4)).toEqual([''])
  })

  test('lireTexte : frontmatter, liens et rétroliens en partie 1, suite par partie, masque, note devenue secrète', () => {
    const n = trouveNote([idx], 'Ponts bas')!.note
    const texte = '---\naliases: [Ponts]\ntype: decision\n---\nVoir [[Router]]. sk-ant-abcdef1234\n\n' + 'b'.repeat(30)
    const un = lireTexte(idx, n, texte, 1, MASQUE_TEST, 10)
    expect(un).toMatch(/^# Ponts bas \(Tech\/Ponts bas\.md\) · coffre « Cerveau » · partie 1 sur 2$/m)
    expect(un).toMatch(/^Frontmatter :\naliases: \[Ponts\]\ntype: decision$/m)
    expect(un).toMatch(/^Liens : Router$/m)
    expect(un).toMatch(/^Rétroliens : Router$/m)
    expect(un).not.toMatch(/sk-ant/)
    expect(un).toMatch(/Suite : mcp__revo-flow__coffre action lire, note « Tech\/Ponts bas\.md », partie 2\./)
    const deux = lireTexte(idx, n, texte, 2, MASQUE_TEST, 10)
    expect(deux).toMatch(/partie 2 sur 2/)
    expect(deux).not.toMatch(/Frontmatter|Suite/)
    expect(deux).toMatch(/b{30}/)
    expect(lireTexte(idx, n, texte, 3, ident, 10)).toBe('revo-flow coffre : « Ponts bas » n’a que 2 parties.')
    expect(lireTexte(idx, n, '---\nrevo-flow: non\n---\nx', 1, ident)).toBe('revo-flow coffre : « Ponts bas » est exclue par les réglages.')
    expect(lireTexte(idx, n, 'court', Number.NaN, ident)).toMatch(/partie 1 sur 1\nFrontmatter : aucun\nLiens : aucun\nRétroliens : Router\n---\ncourt$/)
  })

  test(`lireTexte au plafond par défaut : une partie de ${LIRE_TOKENS} tokens au plus, et la suite annoncée`, () => {
    const n = trouveNote([idx], 'Ponts bas')!.note
    const long = Array.from({ length: 20 }, (_, i) => `Paragraphe ${i} ${'mot '.repeat(250)}`).join('\n\n')
    const r = lireTexte(idx, n, long, 1, ident)
    const corps = r.slice(r.indexOf('\n---\n') + 5, r.indexOf('\nSuite : '))
    expect(tokensOf(corps)).toBeLessThanOrEqual(LIRE_TOKENS)
    expect(tokensOf(corps)).toBeGreaterThan(LIRE_TOKENS / 2)
    expect(r).toMatch(/partie 1 sur 3/)
    expect(r).toMatch(/Suite : mcp__revo-flow__coffre action lire, note « Tech\/Ponts bas\.md », partie 2\.$/)
    const deux = lireTexte(idx, n, long, 2, ident)
    expect(tokensOf(deux.slice(deux.indexOf('\n---\n') + 5, deux.indexOf('\nSuite : ')))).toBeLessThanOrEqual(LIRE_TOKENS)
  })

  test('coffreActif : au moins un chemin', () => {
    expect(coffreActif(coffreOptions({}))).toBe(false)
    expect(coffreActif(coffreOptions({ coffre: '/Users/x/Cerveau' }))).toBe(true)
  })
})
