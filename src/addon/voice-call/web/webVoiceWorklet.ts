import { WEB_VOICE_PROCESSOR, WEB_VOICE_SAMPLE_RATE } from './webVoiceProtocol'

/**
 * The audio processor of a web call, served to the page as a file: it runs in
 * the browser's audio thread, so it is plain JavaScript with no imports.
 *
 * It does both directions at the rate of the device, whatever it is: a context
 * at 24 kHz is not possible in every browser with a microphone.
 *
 * - Microphone: averages the samples down to 24 kHz, and posts 40 ms at a time.
 * - Bot: plays what arrives, interpolating up from 24 kHz. A little is kept
 *   before starting, so an uneven network does not cut the voice.
 *
 * Gets: an ArrayBuffer (audio), `{ clear }`, `{ drain: id }`.
 * Posts: an ArrayBuffer (audio), `{ drained: id }`, `{ playing: boolean }`.
 */
export const WEB_VOICE_WORKLET_SOURCE = `
const RATE = ${WEB_VOICE_SAMPLE_RATE}
const FRAME = RATE * 0.04
const START_WITH = RATE * 0.08
const QUIET_AFTER = sampleRate * 0.25

class WabotVoiceCall extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new Int16Array(FRAME)
    this.framed = 0
    this.sum = 0
    this.weight = 0

    this.queue = []
    this.queued = 0
    this.offset = 0
    this.started = false
    this.waited = 0
    this.previous = 0
    this.next = 0
    this.phase = 0
    this.playing = false
    this.quiet = 0

    this.port.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer) {
        const samples = new Int16Array(data)
        this.queue.push(samples)
        this.queued += samples.length
      } else if (data.clear) {
        this.clear()
      } else if (data.drain !== undefined) {
        this.queue.push(data.drain)
        if (this.queued === 0) this.skipMarks()
      }
    }
  }

  process(inputs, outputs) {
    this.capture(inputs[0][0], outputs[0][0].length)
    this.play(outputs[0])
    return true
  }

  capture(input, length) {
    const ratio = sampleRate / RATE
    for (let i = 0; i < length; i++) {
      const sample = input ? input[i] : 0
      let left = 1
      while (left > 1e-9) {
        const take = Math.min(left, ratio - this.weight)
        this.sum += sample * take
        this.weight += take
        left -= take
        if (this.weight >= ratio - 1e-9) {
          this.emit(this.sum / ratio)
          this.sum = 0
          this.weight = 0
        }
      }
    }
  }

  emit(sample) {
    const limited = Math.max(-1, Math.min(1, sample))
    this.frame[this.framed++] = limited < 0 ? limited * 0x8000 : limited * 0x7fff
    if (this.framed < FRAME) return
    const { buffer } = this.frame
    this.frame = new Int16Array(FRAME)
    this.framed = 0
    this.port.postMessage(buffer, [buffer])
  }

  play(channels) {
    const output = channels[0]
    if (!this.started && this.queued > 0) {
      this.waited += (output.length * RATE) / sampleRate
      // Something shorter than the margin is played too, a moment later.
      if (this.queued >= START_WITH || this.waited >= START_WITH) this.started = true
    }
    const step = RATE / sampleRate
    let sounding = false
    for (let i = 0; i < output.length; i++) {
      this.phase += step
      while (this.phase >= 1) {
        this.phase -= 1
        this.previous = this.next
        this.next = this.read()
      }
      output[i] = this.previous + (this.next - this.previous) * this.phase
      if (this.started) sounding = true
    }
    for (let c = 1; c < channels.length; c++) channels[c].set(output)

    this.quiet = sounding ? 0 : this.quiet + output.length
    if (sounding && !this.playing) this.setPlaying(true)
    if (this.playing && this.quiet >= QUIET_AFTER) this.setPlaying(false)
  }

  read() {
    if (!this.started) return 0
    this.skipMarks()
    if (this.queue.length === 0) {
      this.started = false
      this.waited = 0
      return 0
    }
    const samples = this.queue[0]
    const sample = samples[this.offset++] / 0x8000
    this.queued--
    if (this.offset >= samples.length) {
      this.queue.shift()
      this.offset = 0
      this.skipMarks()
    }
    return sample
  }

  /** The marks at the head of the queue: all the audio before them was played. */
  skipMarks() {
    while (typeof this.queue[0] === 'number') this.port.postMessage({ drained: this.queue.shift() })
  }

  clear() {
    const marks = this.queue.filter((item) => typeof item === 'number')
    this.queue = []
    this.queued = 0
    this.offset = 0
    this.started = false
    this.waited = 0
    for (const drained of marks) this.port.postMessage({ drained })
    if (this.playing) this.setPlaying(false)
  }

  setPlaying(playing) {
    this.playing = playing
    this.port.postMessage({ playing })
  }
}

registerProcessor('${WEB_VOICE_PROCESSOR}', WabotVoiceCall)
`
