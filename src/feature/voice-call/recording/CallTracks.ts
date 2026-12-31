import { VoiceAudioFormat } from '../IVoiceMediaStream'
import { PhoneAudio } from '../PhoneAudio'
import { SAMPLES_PER_SECOND } from './wav'

const SAMPLES_PER_MS = SAMPLES_PER_SECOND / 1000
/** µ-law for nothing being heard. */
const SILENCE = 0xff

interface IPiece {
  /** The sample of the call where it starts. */
  at: number
  audio: Buffer
}

/**
 * Puts together what each side says in a call, in the moment it is heard: the
 * caller on the left and the bot on the right, in µ-law at 8 kHz.
 *
 * The bot sends its audio faster than it is heard, so each piece starts when
 * the one before ends, and what an interruption drops was never heard.
 */
export class CallTracks {
  private toPhone: Record<'caller' | 'bot', (audio: Buffer) => Buffer>
  private startedAt: number
  /** How far the audio of the caller goes ahead of the clock: some was waiting. */
  private ahead = 0
  private taken = 0
  private callerEnd = 0
  private botEnd = 0
  private caller: IPiece[] = []
  private bot: IPiece[] = []

  constructor(
    format: VoiceAudioFormat,
    private clock: () => number = () => performance.now(),
  ) {
    const converter = () => {
      if (format === 'g711_ulaw') return (audio: Buffer) => audio
      const phone = new PhoneAudio()
      return (audio: Buffer) => phone.encode(audio)
    }
    this.toPhone = { caller: converter(), bot: converter() }
    this.startedAt = clock()
  }

  /** Samples of the call that are waiting to be taken. */
  get ready(): number {
    return this.callerEnd - this.taken
  }

  /** The audio of the caller always comes, silence too: it is what sets the pace. */
  callerSaid(given: Buffer): void {
    const audio = this.toPhone.caller(given)
    this.caller.push({ at: this.callerEnd, audio })
    this.callerEnd += audio.length
    this.ahead = Math.max(this.ahead, this.callerEnd - this.elapsed())
  }

  botSaid(given: Buffer): void {
    const audio = this.toPhone.bot(given)
    const at = Math.max(this.now(), this.botEnd)
    this.bot.push({ at, audio })
    this.botEnd = at + audio.length
  }

  /** What the bot was still going to say is not heard. */
  botInterrupted(): void {
    const now = this.now()
    if (this.botEnd <= now) return
    this.bot = this.bot
      .filter(({ at }) => at < now)
      .map(({ at, audio }) => ({ at, audio: audio.subarray(0, now - at) }))
    this.botEnd = now
  }

  /** The audio of both that is ready, once. */
  take(): Buffer {
    return this.takeUntil(this.callerEnd)
  }

  /** The call ended: what is left, up to the last thing that was heard. */
  end(): Buffer {
    this.botInterrupted()
    return this.takeUntil(Math.max(this.callerEnd, this.botEnd))
  }

  private takeUntil(end: number): Buffer {
    const from = this.taken
    const both = Buffer.alloc(Math.max(0, end - from) * 2, SILENCE)
    this.caller = place(this.caller, both, 0, from, end)
    this.bot = place(this.bot, both, 1, from, end)
    this.taken = Math.max(from, end)
    return both
  }

  private now(): number {
    return this.elapsed() + this.ahead
  }

  private elapsed(): number {
    return Math.round((this.clock() - this.startedAt) * SAMPLES_PER_MS)
  }
}

/** Writes the pieces in their channel. Gives back the ones that go on after the end. */
function place(pieces: IPiece[], both: Buffer, channel: 0 | 1, from: number, end: number) {
  for (const { at, audio } of pieces) {
    const last = Math.min(audio.length, end - at)
    for (let i = Math.max(0, from - at); i < last; i++) {
      both[(at + i - from) * 2 + channel] = audio[i]
    }
  }
  return pieces.filter(({ at, audio }) => at + audio.length > end)
}
