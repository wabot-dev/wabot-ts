/** From the 24 kHz that speech models give to the 8 kHz of a phone. */
const RATIO = 3
const TAPS = 63
/** Just under the 4 kHz that fit at 8 kHz: what is above would be heard as noise. */
const CUTOFF = 3400 / 24_000
const LOW_PASS = lowPass()

/** Turns the audio of a speech model (PCM of 16 bits at 24 kHz) into the one of a phone call (µ-law at 8 kHz). */
export class PhoneAudio {
  /** The samples that the filter still needs, from before the next piece. */
  private samples = new Float64Array(TAPS - 1)
  private odd: Buffer = Buffer.alloc(0)

  /** Each piece goes on from the one before: they can be cut anywhere. */
  encode(piece: Buffer): Buffer {
    const pcm = this.odd.length > 0 ? Buffer.concat([this.odd, piece]) : piece
    const count = pcm.length >> 1
    this.odd = pcm.subarray(count * 2)

    const samples = new Float64Array(this.samples.length + count)
    samples.set(this.samples)
    for (let i = 0; i < count; i++) samples[this.samples.length + i] = pcm.readInt16LE(i * 2)

    const ready = Math.max(0, Math.ceil((samples.length - TAPS + 1) / RATIO))
    const audio = Buffer.alloc(ready)
    for (let i = 0; i < ready; i++) {
      let sum = 0
      for (let tap = 0; tap < TAPS; tap++) sum += samples[i * RATIO + tap] * LOW_PASS[tap]
      audio[i] = toMuLaw(sum)
    }
    this.samples = samples.slice(ready * RATIO)
    return audio
  }
}

/** A windowed sinc: it lets the voice through and stops what does not fit. */
function lowPass(): number[] {
  const middle = (TAPS - 1) / 2
  const taps = Array.from({ length: TAPS }, (_, i) => {
    const x = i - middle
    const sinc = x === 0 ? 2 * CUTOFF : Math.sin(2 * Math.PI * CUTOFF * x) / (Math.PI * x)
    return sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (TAPS - 1)))
  })
  const total = taps.reduce((sum, tap) => sum + tap, 0)
  return taps.map((tap) => tap / total)
}

/** G.711 µ-law. */
function toMuLaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0
  const magnitude = Math.min(Math.round(Math.abs(sample)), 32_635) + 0x84
  const exponent = 31 - Math.clz32(magnitude) - 7
  const mantissa = (magnitude >> (exponent + 3)) & 0x0f
  return ~(sign | (exponent << 4) | mantissa) & 0xff
}
