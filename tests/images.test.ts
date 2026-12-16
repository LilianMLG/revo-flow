// Les images jointes (v3.18), logique pure : la ligne écrite par Claude Code dans la transcription, les blocs donnés aux agents.
import { describe, expect, test } from 'claude-code/testing'
import { IMAGES_MAX, ajouteImages, extensionImage, imagesBrief, imagesDuTranscrit, imagesMessage, imagesPlan } from '../hooks/images'

/** Une ligne de transcription comme Claude Code 2.1.349 l'écrit à côté d'une image. */
const ligne = (texte: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'user', promptId: 'p1', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: texte }] }, ...over })

describe('imagesDuTranscrit', () => {
  test('les chemins du prompt demandé, espaces, accents et virgules compris, sans doublon', () => {
    const capture = '/Users/x/Desktop/Capture d’écran 2026-11-27 à 22.04.18.png'
    const t = [ligne(`[Image: source: ${capture}]`), ligne('[Image: source: /tmp/a, b.png]'), ligne(`[Image: source: ${capture}]`)].join('\n')
    expect(imagesDuTranscrit(t, 'p1')).toEqual([capture, '/tmp/a, b.png'])
  })

  test('un chemin Windows, des dimensions à la suite, plusieurs images dans un même message', () => {
    const deux = ligne('', { message: { content: [{ type: 'text', text: '[Image: source: C:\\Users\\x\\m.png]' }, { type: 'text', text: '[Image: source: /t/2.png, original 3840x2160, displayed at 2000x1125. Multiply…]' }] } })
    expect(imagesDuTranscrit(deux, 'p1')).toEqual(['C:\\Users\\x\\m.png', '/t/2.png'])
    expect(imagesDuTranscrit(ligne('', { message: { content: '[Image source: /t/3.png]' } }), 'p1')).toEqual(['/t/3.png'])
  })

  test('un autre prompt, un texte tapé qui imite la forme, une ligne coupée ou sans contenu : rien', () => {
    const t = [
      ligne('[Image: source: /t/autre.png]', { promptId: 'p0' }),
      ligne('[Image: source: /etc/secret.png]', { isMeta: undefined }),
      ligne('regarde [Image: source: /t/milieu.png] ici'),
      ligne('[Image #2] c’est lequel'),
      ligne('[Image: source: /t/coupee.png]').slice(0, -20),
      ligne('', { message: { content: { texte: '[Image: source: /t/x.png]' } } }),
      ligne('', { message: undefined, note: '[Image' }),
      '',
    ].join('\n')
    expect(imagesDuTranscrit(t, 'p1')).toEqual([])
  })
})

test('ajouteImages : à la suite, sans doublon, les plus récentes au-delà du plafond', () => {
  expect(ajouteImages(undefined, ['/a'])).toEqual(['/a'])
  expect(ajouteImages(['/a', '/b'], ['/b', '/c'])).toEqual(['/a', '/b', '/c'])
  const beaucoup = Array.from({ length: IMAGES_MAX + 2 }, (_, i) => `/${i}`)
  expect(ajouteImages([], beaucoup)).toEqual(beaucoup.slice(2))
})

test('extensionImage : le type MIME, sinon le chemin, sinon png', () => {
  expect(extensionImage('image/jpeg')).toBe('jpg')
  expect(extensionImage('image/webp', '/a.png')).toBe('webp')
  expect(extensionImage(undefined, '/x/IMG_5339.JPG')).toBe('jpg')
  expect(extensionImage(undefined, '/x/sans')).toBe('png')
})

test('les textes : le bloc des agents, la réponse du plan, le contexte d’un message', () => {
  expect(imagesBrief([])).toBe('')
  expect(imagesBrief(['/a.png', '/b.png'])).toMatch(/^## Images jointes par l'utilisateur\n[\s\S]*Ouvre avec Read[\s\S]*\n- \/a\.png\n- \/b\.png$/)
  expect(imagesPlan(0)).toBe('')
  expect(imagesPlan(1)).toContain('1 image jointe par l')
  expect(imagesPlan(2)).toContain('2 images jointes par l')
  expect(imagesMessage(['/a.png'])).toMatch(/1 image jointe à ce message, gardée pour les agents[\s\S]*- \/a\.png[\s\S]*Un agent déjà au travail ne les a pas/)
})
