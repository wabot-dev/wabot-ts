import assert from 'node:assert/strict'
import test from 'node:test'
import { audioMs, CallerVoice } from './CallerVoice'
import { VoiceAudioFormat } from './IVoiceMediaStream'
import { PhoneAudio } from './PhoneAudio'

type Said = [loudness: number, ms: number][]

/** Plays `before`, the engine notices a sound, and plays `after`. In pieces of 20 ms. */
function caller(format: VoiceAudioFormat, before: Said, after: Said = []) {
  const voice = new CallerVoice(format)
  const phone = new PhoneAudio()
  let at = 0
  const play = (said: Said) => {
    for (const [loudness, ms] of said) {
      for (let piece = 0; piece < ms / 20; piece++) {
        const pcm = Buffer.alloc(480 * 2)
        for (let i = 0; i < 480; i++) {
          const sample = Math.sin((2 * Math.PI * 300 * at++) / 24_000)
          pcm.writeInt16LE(Math.round(sample * loudness * 0x7fff), i * 2)
        }
        voice.heard((format === 'pcm16' ? pcm : phone.encode(pcm)).toString('base64'))
      }
    }
  }
  play(before)
  voice.begin()
  play(after)
  return voice
}

test.describe('CallerVoice', () => {
  test('knows how long a piece of audio sounds', () => {
    assert.equal(audioMs(Buffer.alloc(480).toString('base64'), 'pcm16'), 10)
    assert.equal(audioMs(Buffer.alloc(160).toString('base64'), 'g711_ulaw'), 20)
  })

  for (const format of ['pcm16', 'g711_ulaw'] as const) {
    const close = (ms: number, expected: number) =>
      assert.ok(Math.abs(ms - expected) <= 25, `${ms} ms, not ${expected}`)

    test(`tells a voice from a short noise (${format})`, () => {
      const noise = caller(format, [[0, 2000], [0.3, 80]], [[0, 300]]) // prettier-ignore
      close(noise.soundMs, 80)
      close(noise.quietMs, 300)
      close(caller(format, [[0, 2000], [0.3, 160]], [[0.3, 140]]).soundMs, 300) // prettier-ignore
      assert.equal(caller(format, [[0, 1000]]).turnMs, 0)
      assert.equal(caller(format, []).turnMs, 0)
    })

    test(`the pause between two words is part of the same sound (${format})`, () => {
      const words = caller(format, [[0, 2000], [0.3, 100]], [[0, 400], [0.3, 200]]) // prettier-ignore
      close(words.soundMs, 300)
      const noises = caller(format, [[0, 2000], [0.3, 100]], [[0, 800], [0.3, 60]]) // prettier-ignore
      close(noises.soundMs, 60)
      close(noises.turnMs, 160)
    })

    test(`does not take the noise of the place for a voice (${format})`, () => {
      const click = caller(format, [[0.015, 3000], [0.045, 80]], [[0.015, 300]]) // prettier-ignore
      close(click.soundMs, 80)
      assert.ok(click.turnMs > 300, 'but it cannot be sure that nobody spoke')
      close(caller(format, [[0.015, 3000], [0.2, 100]], [[0.2, 200]]).soundMs, 300) // prettier-ignore
    })

    test(`hears who has been speaking all the time (${format})`, () => {
      close(caller(format, [[0.2, 6000]], [[0.2, 200]]).soundMs, 700) // prettier-ignore
    })

    test(`a low voice after a loud noise is a voice (${format})`, () => {
      close(caller(format, [[0, 2000], [0.8, 60]], [[0, 900], [0.04, 300]]).soundMs, 300) // prettier-ignore
    })
  }
})
