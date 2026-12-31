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

  test('stops at once when the person interrupts, and plays what comes next', () => {
    const page = load(48_000)
    page.send(pcm(5, tone(440)))
    page.send({ drain: 1 })
    page.run(0.2)
    page.send({ clear: true })
    assert.deepEqual(page.drained(), [1])
    assert.deepEqual(page.states(), [true, false])
    const after = page.run(0.5)
    assert.ok(after.slice(4).every((s) => s === 0))

    page.send(pcm(0.5, tone(440)))
    assert.ok(measure(page.run(0.5), 48_000).rms > 0.2)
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
