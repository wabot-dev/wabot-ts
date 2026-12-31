import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { PhoneAudio } from './PhoneAudio'

/** A second of a tone, as a speech model gives it. */
function tone(hertz: number, volume = 10_000): Buffer {
  const audio = Buffer.alloc(24_000 * 2)
  for (let i = 0; i < 24_000; i++) {
    const sample = Math.sin((2 * Math.PI * hertz * i) / 24_000) * volume
    audio.writeInt16LE(Math.round(sample), i * 2)
  }
  return audio
}

/** As a phone hears it. */
function decode(muLaw: Buffer): number[] {
  return [...muLaw].map((byte) => {
    const value = ~byte & 0xff
    const exponent = (value >> 4) & 7
    const magnitude = ((((value & 0x0f) << 3) + 0x84) << exponent) - 0x84
    return value & 0x80 ? -magnitude : magnitude
  })
}

/** How loud a tone is in an audio at 8 kHz. */
function loudness(samples: number[], hertz: number): number {
  let [sin, cos] = [0, 0]
  samples.forEach((sample, i) => {
    sin += sample * Math.sin((2 * Math.PI * hertz * i) / 8000)
    cos += sample * Math.cos((2 * Math.PI * hertz * i) / 8000)
  })
  return (2 * Math.hypot(sin, cos)) / samples.length
}

describe('PhoneAudio', () => {
  test('a voice sounds the same, at the speed of the phone', () => {
    for (const hertz of [200, 1000, 3000]) {
      const heard = decode(new PhoneAudio().encode(tone(hertz)))
      assert.ok(Math.abs(heard.length - 8000) < 10, `${heard.length} samples`)
      const volume = loudness(heard, hertz)
      // Less than a decibel of difference.
      assert.ok(Math.abs(volume - 10_000) < 1000, `${hertz} Hz is heard at ${volume}`)
    }
  })

  test('what does not fit in a phone is not turned into noise', () => {
    // At 8 kHz, 6 kHz would come back as a tone of 2 kHz.
    const heard = decode(new PhoneAudio().encode(tone(6000)))
    assert.ok(loudness(heard, 2000) < 100)
  })

  test('it does not matter where the network cuts it', () => {
    const audio = tone(700)
    const whole = new PhoneAudio().encode(audio)
    for (const size of [1, 7, 333, 4096]) {
      const phone = new PhoneAudio()
      const pieces: Buffer[] = []
      const end = size === 1 ? 3000 : audio.length
      for (let i = 0; i < end; i += size) pieces.push(phone.encode(audio.subarray(i, i + size)))
      const joined = Buffer.concat(pieces)
      assert.deepEqual(joined, whole.subarray(0, joined.length))
      assert.ok(joined.length >= Math.floor((end / 2 - 62) / 3))
    }
  })

  test('silence is silence, and the loudest does not overflow', () => {
    assert.ok(new PhoneAudio().encode(Buffer.alloc(3000)).every((byte) => byte === 0xff))
    const loudest = Buffer.alloc(6000)
    for (let i = 0; i < 3000; i++) loudest.writeInt16LE(-32_768, i * 2)
    // It takes 21 samples to get there from the silence before it.
    const heard = decode(new PhoneAudio().encode(loudest)).slice(21)
    assert.ok(heard.every((sample) => sample < -31_000))
  })
})
