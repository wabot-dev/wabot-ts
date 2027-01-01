import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { SpeechText } from './SpeechText'

/** What is said of a text that arrives in pieces of a size. */
function said(text: string, size = 4): string[] {
  const speech = new SpeechText()
  const parts: string[] = []
  for (let i = 0; i < text.length; i += size) parts.push(...speech.push(text.slice(i, i + size)))
  return [...parts, ...speech.flush()]
}

describe('SpeechText', () => {
  test('gives each sentence as soon as it is complete', () => {
    const speech = new SpeechText()
    assert.deepEqual(speech.push('Claro, tenemos cita el martes.'), [])
    assert.deepEqual(speech.push(' ¿Le sirve'), ['Claro, tenemos cita el martes.'])
    assert.deepEqual(speech.push(' a las diez?'), [])
    assert.deepEqual(speech.flush(), ['¿Le sirve a las diez?'])
    assert.deepEqual(speech.flush(), [])
  })

  test('a very short sentence goes with the next one', () => {
    assert.deepEqual(said('Sí. Claro que sí, Ana. La esperamos mañana.'), [
      'Sí. Claro que sí, Ana.',
      'La esperamos mañana.',
    ])
  })

  test('numbers, emails and hours are not cut', () => {
    const text = 'Cuesta 3.500 pesos, escriba a ana_ruiz@clinica.co antes de las 5:30.'
    assert.deepEqual(said(text), [text])
  })

  test('control tokens are not said, however they arrive', () => {
    const text = '<|audio_text|><|caption_quality_9|>Hola, ¿en qué le puedo ayudar? <|end|>'
    for (const size of [1, 2, 3, 7, 100]) {
      assert.deepEqual(said(text, size), ['Hola, ¿en qué le puedo ayudar?'])
    }
    assert.deepEqual(said('Hasta luego. <|caption_qual'), ['Hasta luego.'])
  })

  test('the marks of a written text are not said', () => {
    assert.deepEqual(said('## Horarios\n**Lunes**: de `8` a 5.\n\n---\n'), [
      'Horarios Lunes: de 8 a 5.',
    ])
    assert.deepEqual(said('... 😊 \n'), [])
  })

  test('what has no end is cut at a pause, without losing anything', () => {
    const text = 'la sede del norte abre todos los días menos los festivos, '.repeat(8).trim()
    const parts = said(text)
    assert.ok(parts.length > 1)
    for (const part of parts.slice(0, -1)) assert.match(part, /,$/)
    assert.equal(parts.join(' '), text)
    assert.equal(said('a'.repeat(450)).join(''), 'a'.repeat(450))
  })

  test('what was not going to be heard is forgotten', () => {
    const speech = new SpeechText()
    speech.push('Le decía que')
    speech.reset()
    assert.deepEqual(speech.flush(), [])
  })
})
