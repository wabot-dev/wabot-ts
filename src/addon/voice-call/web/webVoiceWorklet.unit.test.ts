import assert from 'node:assert/strict'
import test from 'node:test'
import { WEB_VOICE_WORKLET_SOURCE } from './webVoiceWorklet'

const BLOCK = 128

/** The processor as a browser with a device at `rate` runs it. */
function load(rate: number) {
  const posted: any[] = []
  class AudioWorkletProcessor {
    port = { onmessage: (_: { data: unknown }) => {}, postMessage: (m: unknown) => posted.push(m) }
  }
  let Processor: any
  const register = (_name: string, ctor: unknown) => (Processor = ctor)
  new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    WEB_VOICE_WORKLET_SOURCE,
  )(AudioWorkletProcessor, register, rate)
  const processor = new Processor()
  return {
    posted,
    audio: () =>
      posted.filter((m) => m instanceof ArrayBuffer).flatMap((m) => [...new Int16Array(m)]),
    states: () => posted.filter((m) => m.playing !== undefined).map((m) => m.playing),
    drained: () => posted.filter((m) => m.drained !== undefined).map((m) => m.drained),
    send: (data: unknown) => processor.port.onmessage({ data }),
    /** Runs `seconds` of audio, and gives what the speakers got. */
    run(seconds: number, microphone?: (t: number) => number) {
      const heard: number[] = []
      for (let i = 0; i < Math.round((seconds * rate) / BLOCK); i++) {
        const input = microphone
          ? [Float32Array.from({ length: BLOCK }, (_, n) => microphone((i * BLOCK + n) / rate))]
          : []
        const output = [new Float32Array(BLOCK), new Float32Array(BLOCK)]
        assert.equal(processor.process([input], [output]), true)
        assert.deepEqual(output[0], output[1])
        heard.push(...output[0])
      }
      return heard
    },
  }
}

const tone =
  (hz: number, amplitude = 0.5) =>
  (t: number) =>
    amplitude * Math.sin(2 * Math.PI * hz * t)
const pcm = (seconds: number, signal: (t: number) => number) =>
  Int16Array.from({ length: seconds * 24_000 }, (_, n) => signal(n / 24_000) * 0x7fff).buffer

/** Pitch by its zero crossings, and loudness. */
function measure(samples: number[], rate: number) {
  const crossings = samples.filter((s, i) => i > 0 && samples[i - 1] < 0 && s >= 0).length
  const rms = Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length)
  return { hz: crossings / (samples.length / rate), rms }
}

test.describe('web voice worklet', () => {
  for (const rate of [16_000, 24_000, 44_100, 48_000, 96_000]) {
    test(`sends the microphone of a ${rate} Hz device at 24 kHz`, () => {
      const page = load(rate)
      page.run(1, tone(440))
      const frames = page.posted.filter((m) => m instanceof ArrayBuffer)
      assert.ok(frames.every((frame) => frame.byteLength === 960 * 2))
      assert.ok(Math.abs(frames.length - 25) <= 1, `${frames.length} frames of 40 ms`)
      const { hz, rms } = measure(
        page.audio().map((s) => s / 0x7fff),
        24_000,
      )
      assert.ok(Math.abs(hz - 440) < 6, `${hz} Hz`)
      assert.ok(Math.abs(rms - 0.354) < 0.01, `rms ${rms}`)
    })

    test(`plays the bot on a ${rate} Hz device`, () => {
      const page = load(rate)
      page.send(pcm(1, tone(440)))
      const heard = page.run(1.5).slice(0, rate)
      const { hz, rms } = measure(heard, rate)
      assert.ok(Math.abs(hz - 440) < 6, `${hz} Hz`)
      assert.ok(Math.abs(rms - 0.354) < 0.01, `rms ${rms}`)
      assert.deepEqual(page.states(), [true, false])
    })
  }

  test('sends silence while there is no microphone, so the bot knows the turn ended', () => {
    const page = load(48_000)
    page.run(0.5)
    assert.ok(page.audio().length > 0)
    assert.ok(page.audio().every((s) => s === 0))
  })

  test('limits what is too loud, without turning it around', () => {
    const page = load(48_000)
    page.run(0.2, () => 1.7)
    assert.ok(page.audio().every((s) => s === 0x7fff))
  })

  test('says when what came before each mark was played, and not before', () => {
    const page = load(48_000)
    page.send(pcm(0.5, tone(440)))
    page.send({ drain: 1 })
    page.send(pcm(0.5, tone(440)))
    page.send({ drain: 2 })
    page.run(0.45)
    assert.deepEqual(page.drained(), [])
    page.run(0.3)
    assert.deepEqual(page.drained(), [1])
    page.run(0.5)
    assert.deepEqual(page.drained(), [1, 2])
    page.send({ drain: 3 })
    assert.deepEqual(page.drained(), [1, 2, 3])
  })

  /** Syllables of 200 ms, with a dip where each one ends. */
  const syllables = (t: number) => tone(220)(t) * Math.sin(Math.PI * ((t / 0.2) % 1))
  /** When the last thing was heard, in seconds, and the largest jump between two samples. */
  const ending = (heard: number[], rate: number) => ({
    at: heard.reduce((last, s, i) => (Math.abs(s) > 0.001 ? i : last), 0) / rate,
    jump: Math.max(...heard.map((s, i) => (i > 0 ? Math.abs(s - heard[i - 1]) : 0))),
  })

  for (const rate of [24_000, 44_100, 48_000]) {
    test(`interrupted, it ends the syllable at ${rate} Hz, and plays what comes next`, () => {
      const page = load(rate)
      page.send(pcm(5, syllables))
      page.send({ drain: 1 })
      // In the middle of the second one, that ends at 0.4.
      const before = page.run(0.3)
      page.send({ clear: true })
      const heard = [...before, ...page.run(0.5)]
      const { at, jump } = ending(heard, rate)
      assert.ok(at > 0.36 && at < 0.42, `heard until ${at}`)
      // Not a click: no steeper than the sound itself.
      assert.ok(jump < (2 * Math.PI * 220 * 0.5) / rate + 0.001, `jump of ${jump}`)
      assert.deepEqual(page.drained(), [1])
      assert.deepEqual(page.states(), [true, false])

      page.send(pcm(0.5, tone(440)))
      assert.ok(measure(page.run(0.5), rate).rms > 0.2)
    })
  }

  test('interrupted in a sound without dips, it fades out in 200 ms', () => {
    const page = load(48_000)
    page.send(pcm(5, tone(220)))
    const heard = [...page.run(0.3), ...(page.send({ clear: true }), page.run(0.5))]
    const { at, jump } = ending(heard, 48_000)
    assert.ok(at < 0.51, `heard until ${at}`)
    assert.ok(jump < 0.016, `jump of ${jump}`)
  })

  test('interrupted before it was heard, it says nothing', () => {
    const page = load(48_000)
    page.send(pcm(0.05, tone(440)))
    page.send({ drain: 1 })
    page.send({ clear: true })
    assert.deepEqual(page.drained(), [1])
    assert.ok(page.run(0.5).every((s) => s === 0))
  })

  test('lowers its voice in doubt, and brings it back, without losing a word', () => {
    const page = load(48_000)
    page.send(pcm(3, tone(440)))
    page.run(0.5)
    page.send({ duck: true })
    page.run(0.1)
    const low = measure(page.run(0.3), 48_000)
    page.send({ duck: false })
    page.run(0.1)
    const back = measure(page.run(0.3), 48_000)
    assert.ok(Math.abs(low.rms - 0.354 / 4) < 0.01, `rms ${low.rms}`)
    assert.ok(Math.abs(back.rms - 0.354) < 0.01, `rms ${back.rms}`)
    const left = page.run(3).filter((s) => s !== 0).length / 48_000
    assert.ok(Math.abs(left - 1.7) < 0.12, `${left} s left`)
  })

  test('interrupted with its voice lowered, the end is low and the next answer is not', () => {
    const page = load(48_000)
    page.send(pcm(3, tone(440)))
    page.run(0.3)
    page.send({ duck: true })
    page.run(0.2)
    page.send({ clear: true })
    assert.ok(Math.max(...page.run(0.5)) < 0.13)
    page.send(pcm(0.5, tone(440)))
    assert.ok(Math.max(...page.run(0.5)) > 0.49)
  })

  test('plays something shorter than the margin', () => {
    const page = load(48_000)
    page.send(pcm(0.03, () => 0.5))
    const heard = page.run(0.3).filter((s) => s > 0.4).length
    assert.ok(Math.abs(heard - 0.03 * 48_000) < 10, `${heard} samples`)
  })

  test('audio in uneven pieces sounds the same as in one', () => {
    const whole = load(44_100)
    const pieces = load(44_100)
    const audio = pcm(1, tone(300))
    whole.send(audio)
    for (let at = 0; at < audio.byteLength; at += 2 * 777) {
      pieces.send(audio.slice(at, at + 2 * 777))
    }
    assert.deepEqual(pieces.run(1.2), whole.run(1.2))
  })
})
