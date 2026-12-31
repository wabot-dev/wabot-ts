import { VoiceAudioFormat } from './IVoiceMediaStream'

/** What each µ-law byte is worth, without its sign, in 16 bits. */
const MU_LAW = Float64Array.from({ length: 256 }, (_, byte) => {
  const inverted = ~byte & 0xff
  return ((((inverted & 0xf) << 3) + 0x84) << ((inverted >> 4) & 7)) - 0x84
})
/** How far back to look for what the line sounds like when nobody speaks. */
const KEPT_MS = 6000
/** What the engine takes, at most, to tell that a sound began. */
const NOTICED_WITHIN_MS = 500
/** Below this (-50 dB) there is nobody. */
const SILENCE = 0.003
/** This is a voice, however loud the place seems: they may have been speaking all the time. */
const LOUD = 0.05
/** Longer than the pause between two words: what comes after is another sound. */
export const PAUSE_MS = 700

/** How long a piece of audio sounds. */
export function audioMs(audioBase64: string, format: VoiceAudioFormat): number {
  return Buffer.byteLength(audioBase64, 'base64') / (format === 'pcm16' ? 48 : 8)
}

/**
 * How long the caller has been making themselves heard. The detector of the
 * model says that a sound began, but only says that it was a short noise once it
 * is sure of the silence after it: too late for a caller who does want to speak.
 */
export class CallerVoice {
  /** Voice in the sound of now, or in the last one: what stands out from the noise of the place. */
  soundMs = 0
  /** All that was heard since `begin()`: with nothing, nobody spoke. */
  turnMs = 0
  /** Since the last sound. */
  quietMs = 0

  private kept: { ms: number; level: number }[] = []
  private keptMs = 0
  private place = 0
  private loudest = 0

  constructor(private format: VoiceAudioFormat) {}

  /** All the audio of the line, also before `begin()`: it tells how the place sounds. */
  heard(audioBase64: string): void {
    const ms = audioMs(audioBase64, this.format)
    const level = levelOf(Buffer.from(audioBase64, 'base64'), this.format)
    this.kept.push({ ms, level })
    this.keptMs += ms
    while (this.keptMs - this.kept[0].ms >= KEPT_MS) this.keptMs -= this.kept.shift()!.ms
    this.count(ms, level)
  }

  /** The engine noticed a sound, that began a moment ago. */
  begin(): void {
    const levels = this.kept.map(({ level }) => level).sort((a, b) => a - b)
    this.place = Math.min(LOUD, (levels[Math.floor(levels.length * 0.1)] ?? 0) * 2.5)
    let from = this.kept.length
    for (let ms = 0; from > 0 && ms < NOTICED_WITHIN_MS;) ms += this.kept[--from].ms
    const lately = this.kept.slice(from)
    this.loudest = Math.max(0, ...lately.map(({ level }) => level))
    this.soundMs = this.turnMs = this.quietMs = 0
    for (const { ms, level } of lately) this.count(ms, level)
    if (this.soundMs === 0) this.quietMs = 0
  }

  private count(ms: number, level: number): void {
    const isAnother = this.quietMs >= PAUSE_MS
    this.loudest = isAnother ? level : Math.max(this.loudest, level)
    const enough = Math.max(SILENCE, this.loudest * 0.2)
    if (level >= enough) this.turnMs += ms
    if (level >= Math.max(enough, this.place)) {
      this.soundMs = isAnother ? ms : this.soundMs + ms
      this.quietMs = 0
    } else this.quietMs += ms
  }
}

/** From 0 to 1. */
function levelOf(audio: Buffer, format: VoiceAudioFormat): number {
  let sum = 0
  if (format === 'g711_ulaw') {
    for (const byte of audio) sum += MU_LAW[byte] ** 2
    return Math.sqrt(sum / (audio.length || 1)) / 0x8000
  }
  const count = audio.length >> 1
  for (let i = 0; i < count; i++) sum += audio.readInt16LE(i * 2) ** 2
  return Math.sqrt(sum / (count || 1)) / 0x8000
}
