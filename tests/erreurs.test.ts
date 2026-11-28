import { describe, expect, test } from 'claude-code/testing'

import { ERREURS_MAX, MESSAGE_MAX, erreursDoctor, faitErreur, messageDe, noteErreur, readErreurs, type ErreurAvalee } from '../hooks/erreurs'

const err = (ou: string, message: string, le = '2026-11-28T14:05:00.000Z', vu = 1): ErreurAvalee => ({ ou, message, le, vu })

describe('noteErreur', () => {
  test('une erreur nouvelle s’ajoute, la liste d’origine n’est pas touchée', () => {
    const avant: ErreurAvalee[] = []
    const apres = noteErreur(avant, err('a', 'x'))
    expect(apres).toEqual([err('a', 'x')])
    expect(avant).toEqual([])
  })

  test('même ou et même message : fusionnées, compteur +1, date mise à jour, la plus récente en dernier', () => {
    let l = noteErreur([], err('a', 'x', '2026-11-28T10:00:00.000Z'))
    l = noteErreur(l, err('b', 'y', '2026-11-28T11:00:00.000Z'))
    l = noteErreur(l, err('a', 'x', '2026-11-28T12:00:00.000Z'))
    expect(l).toEqual([err('b', 'y', '2026-11-28T11:00:00.000Z'), err('a', 'x', '2026-11-28T12:00:00.000Z', 2)])
  })

  test('même ou, message différent : deux entrées', () => {
    const l = noteErreur(noteErreur([], err('a', 'x')), err('a', 'z'))
    expect(l).toHaveLength(2)
  })

  test('bornée à 50, en gardant les plus récentes', () => {
    let l: ErreurAvalee[] = []
    for (let i = 0; i < ERREURS_MAX + 20; i++) l = noteErreur(l, err('ou', `m${i}`))
    expect(l).toHaveLength(ERREURS_MAX)
    expect(l[0]!.message).toBe('m20')
    expect(l.at(-1)!.message).toBe(`m${ERREURS_MAX + 19}`)
  })

  test('une erreur redite remonte en tête de récence et échappe à la coupe', () => {
    let l: ErreurAvalee[] = []
    for (let i = 0; i < ERREURS_MAX; i++) l = noteErreur(l, err('ou', `m${i}`))
    l = noteErreur(l, err('ou', 'm0'))
    l = noteErreur(l, err('ou', 'nouvelle'))
    expect(l.some(e => e.message === 'm0' && e.vu === 2)).toBe(true)
    expect(l.some(e => e.message === 'm1')).toBe(false)
  })

  test('entrée bizarre : ne lève pas', () => {
    const bizarre = [null, undefined, 42, 'texte', [], { ou: 7, message: { a: 1 }, le: null, vu: 'x' }, { vu: NaN }] as unknown as ErreurAvalee[]
    for (const e of bizarre) expect(() => noteErreur([], e)).not.toThrow()
    expect(() => noteErreur(null as unknown as ErreurAvalee[], err('a', 'x'))).not.toThrow()
    expect(noteErreur(null as unknown as ErreurAvalee[], err('a', 'x'))).toEqual([err('a', 'x')])
    expect(noteErreur([], null as unknown as ErreurAvalee)).toEqual([])
    expect(noteErreur([], { vu: -3 } as unknown as ErreurAvalee)[0]!.vu).toBe(1)
  })
})

describe('messageDe et faitErreur', () => {
  test('un message long est coupé à 200 caractères, sur une ligne', () => {
    const m = messageDe(new Error(`${'a'.repeat(500)}\nsuite`))
    expect(m.length).toBeLessThanOrEqual(MESSAGE_MAX)
    expect(m.endsWith('…')).toBe(true)
    expect(m).not.toMatch(/\n/)
  })

  test('première ligne non vide, espaces réduits', () => {
    expect(messageDe(new Error('\n  ENOENT   fichier   absent \nautre'))).toBe('ENOENT fichier absent')
  })

  test('texte, objet, rien, objet circulaire : jamais d’exception', () => {
    expect(messageDe('boum')).toBe('boum')
    expect(messageDe({ code: 3 })).toBe('{"code":3}')
    expect(messageDe(undefined)).toBe('undefined')
    expect(messageDe('')).toBe('erreur sans message')
    const rond: Record<string, unknown> = {}
    rond.moi = rond
    expect(() => messageDe(rond)).not.toThrow()
  })

  test('faitErreur : ou rogné, vue une fois, date donnée', () => {
    expect(faitErreur(' livraison.rapport ', new Error('EPERM'), 'T')).toEqual({ ou: 'livraison.rapport', message: 'EPERM', le: 'T', vu: 1 })
    expect(faitErreur('', 'x', 'T').ou).toBe('?')
  })
})

describe('erreursDoctor', () => {
  test('vide sans erreur, et pour une entrée bizarre', () => {
    expect(erreursDoctor([])).toEqual([])
    expect(erreursDoctor(null as unknown as ErreurAvalee[])).toEqual([])
    expect(erreursDoctor([err('a', 'x')], 0)).toEqual([])
    expect(erreursDoctor([err('a', 'x')], Number.NaN)).toEqual([])
  })

  test('les plus récentes d’abord, « ou : message (×vu, date) »', () => {
    let l = noteErreur([], err('a', 'x', '2026-11-28T10:00:00.000Z'))
    l = noteErreur(l, err('b', 'y', '2026-11-28T11:30:00.000Z'))
    l = noteErreur(l, err('a', 'x', '2026-11-28T12:00:00.000Z'))
    expect(erreursDoctor(l)).toEqual(['a : x (×2, 2026-11-28 12:00)', 'b : y (×1, 2026-11-28 11:30)'])
  })

  test('au plus max lignes (10 par défaut), les plus récentes', () => {
    let l: ErreurAvalee[] = []
    for (let i = 0; i < 25; i++) l = noteErreur(l, err('ou', `m${i}`))
    const lignes = erreursDoctor(l)
    expect(lignes).toHaveLength(10)
    expect(lignes[0]).toMatch(/^ou : m24 /)
    expect(erreursDoctor(l, 3)).toHaveLength(3)
  })

  test('une date qui n’est pas ISO est donnée telle quelle, une date absente est omise', () => {
    expect(erreursDoctor([err('a', 'x', 'hier')])).toEqual(['a : x (×1, hier)'])
    expect(erreursDoctor([err('a', 'x', '')])).toEqual(['a : x (×1)'])
  })
})

describe('sources périodiques et relecture du store', () => {
  test('agents.suivi garde une seule entrée, avec son dernier message, et ne chasse pas les autres', () => {
    let list = noteErreur([], faitErreur('livraison.rapport', new Error('EPERM'), '2026-11-28T10:00:00.000Z'))
    for (let i = 0; i < 80; i++) list = noteErreur(list, faitErreur('agents.suivi', new Error(`agent ${i} injoignable`), '2026-11-28T10:01:00.000Z'))
    expect(list.length).toBe(2)
    expect(list.find(e => e.ou === 'livraison.rapport')?.message).toBe('EPERM')
    const suivi = list.find(e => e.ou === 'agents.suivi')
    expect(suivi?.message).toBe('agent 79 injoignable')
    expect(suivi?.vu).toBe(80)
  })

  test('une autre source garde une entrée par message', () => {
    const list = noteErreur(noteErreur([], faitErreur('cache.graphe', 'a', '')), faitErreur('cache.graphe', 'b', ''))
    expect(list.length).toBe(2)
  })

  test('readErreurs : entrées sûres seulement, bornées ; [] pour une valeur bizarre', () => {
    expect(readErreurs(undefined)).toEqual([])
    expect(readErreurs('x')).toEqual([])
    expect(readErreurs([null, 3, { ou: 'a', message: 'm', le: '', vu: 2 }])).toEqual([{ ou: 'a', message: 'm', le: '', vu: 2 }])
    const trop = Array.from({ length: ERREURS_MAX + 5 }, (_, i) => ({ ou: `o${i}`, message: 'm', le: '', vu: 1 }))
    const lu = readErreurs(trop)
    expect(lu.length).toBe(ERREURS_MAX)
    expect(lu.at(-1)?.ou).toBe(`o${ERREURS_MAX + 4}`)
  })
})
