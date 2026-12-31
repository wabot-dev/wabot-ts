import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { IVoiceCall } from '../IIncomingVoiceCall'
import { IVoiceMediaStream } from '../IVoiceMediaStream'
import { CallRecording } from './CallRecording'
import { CallRecordingRepository } from './CallRecordingRepository'
import { CallRecordings } from './CallRecordings'
import { CallTracks } from './CallTracks'
import { RecordingStore } from './RecordingStore'
import { SAMPLES_PER_SECOND, wavHeader } from './wav'

const DAY_MS = 24 * 3600_000

const logger = new Logger('wabot:call-recordings')
const beingKept = new Set<Promise<void>>()

export interface ICallRecordingOptions {
  /** Deleted after these days. Without it, it is kept until you delete it. */
  keepDays?: number
  /** Links to the app's own data, added to the ones of the channel and of the link. */
  metadata?: Record<string, string>
}

/** Records the calls that are answered with `record`. @internal */
@injectable()
export class CallRecorder {
  constructor(
    private repository: CallRecordingRepository,
    private store: RecordingStore,
    private recordings: CallRecordings,
  ) {}

  /** The audio of the call, that is recorded as it goes by. */
  record(call: IVoiceCall, options: ICallRecordingOptions): IVoiceMediaStream {
    const { keepDays } = options
    if (keepDays !== undefined && !(keepDays > 0)) {
      throw new Error('answer({ record }): keepDays must be more than 0')
    }
    const { callId, channelName, channelId, from, to, direction, metadata } = call.connection
    const recording = new CallRecording({
      callId,
      channelName,
      channelId,
      from,
      to,
      direction,
      status: 'recording',
      expiresAt: keepDays && Date.now() + keepDays * DAY_MS,
      metadata: { ...metadata, ...options.metadata },
    })
    const tape = new Tape(call.media)
    const kept: Promise<void> = this.keep(recording, tape).finally(() => {
      beingKept.delete(kept)
    })
    beingKept.add(kept)
    void this.recordings.sweep()
    return tape
  }

  /** Never rejects: a call goes on even if it cannot be recorded. */
  private async keep(recording: CallRecording, tape: Tape): Promise<void> {
    try {
      await this.repository.create(recording)
      try {
        await this.store.write(recording.id, tape.audio())
        recording.finish('ready', tape.seconds)
      } catch (error) {
        logger.error(`could not keep the audio of the call ${recording.callId}`, error)
        recording.finish('failed', tape.seconds)
      }
      if (!(await this.repository.find(recording.id))) {
        await this.store.delete(recording.id) // Somebody deleted it during the call.
      } else if (recording.status === 'ready' && tape.seconds === 0) {
        await this.recordings.delete(recording) // Nobody got to talk.
      } else {
        await this.repository.update(recording)
      }
    } catch (error) {
      logger.error(`could not record the call ${recording.callId}`, error)
    } finally {
      tape.stop()
    }
  }
}

/** Wait for the recordings of the calls that ended to be kept. @internal */
export async function drainCallRecordings(graceMs: number): Promise<void> {
  if (beingKept.size === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)))
  await Promise.race([Promise.all(beingKept), expired])
  clearTimeout(timer)
  if (beingKept.size > 0) logger.warn(`${beingKept.size} recording(s) may not be whole`)
}

/** Goes between the call and who answers it, and notes what each one says. */
class Tape implements IVoiceMediaStream {
  readonly format
  readonly noiseReduction
  readonly waitForDrain?: IVoiceMediaStream['waitForDrain']
  readonly duck?: IVoiceMediaStream['duck']

  private tracks: CallTracks
  private listeners: ((audioBase64: string) => void)[] = []
  private pieces: Buffer[] = []
  private samples = 0
  private ended = false
  private stopped = false
  private wake = () => {}

  constructor(private media: IVoiceMediaStream) {
    this.format = media.format
    this.noiseReduction = media.noiseReduction
    this.waitForDrain = media.waitForDrain?.bind(media)
    this.duck = media.duck?.bind(media)
    this.tracks = new CallTracks(media.format)
    media.onClose(() => {
      if (!this.ended) this.push(this.tracks.end())
      this.ended = true
      this.wake()
    })
  }

  get seconds(): number {
    return Math.round((this.samples / SAMPLES_PER_SECOND) * 10) / 10
  }

  /** The file, as the call goes on. */
  async *audio(): AsyncGenerator<Buffer> {
    yield wavHeader()
    while (true) {
      yield* this.pieces.splice(0)
      if (this.pieces.length > 0) continue
      if (this.ended) return
      await new Promise<void>((resolve) => (this.wake = resolve))
    }
  }

  /** Nobody is going to keep it: do not hold it in memory. */
  stop(): void {
    this.stopped = true
    this.pieces = []
  }

  onAudio(listener: (audioBase64: string) => void): void {
    this.listeners.push(listener)
    // Only now: what arrived before is given to the first one that listens.
    if (this.listeners.length === 1) this.media.onAudio((audio) => this.heard(audio))
  }

  onDtmf(listener: (digit: string) => void): void {
    this.media.onDtmf(listener)
  }

  onClose(listener: () => void): void {
    this.media.onClose(listener)
  }

  play(audioBase64: string): void {
    this.media.play(audioBase64)
    if (this.recording) this.tracks.botSaid(Buffer.from(audioBase64, 'base64'))
  }

  clear(): void {
    this.media.clear()
    if (this.recording) this.tracks.botInterrupted()
  }

  hangup(reason?: string): void {
    this.media.hangup(reason)
  }

  private get recording(): boolean {
    return !this.ended && !this.stopped
  }

  private heard(audioBase64: string): void {
    if (this.recording) {
      this.tracks.callerSaid(Buffer.from(audioBase64, 'base64'))
      if (this.tracks.ready >= SAMPLES_PER_SECOND) this.push(this.tracks.take())
    }
    for (const listener of this.listeners) listener(audioBase64)
  }

  private push(audio: Buffer): void {
    if (this.stopped || audio.length === 0) return
    this.samples += audio.length / 2
    this.pieces.push(audio)
    this.wake()
  }
}
