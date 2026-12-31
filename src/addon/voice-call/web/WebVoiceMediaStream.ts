import { IVoiceMediaStream, VoiceAudioFormat, VoiceNoiseReduction } from '@/feature/voice-call'
import {
  IWebVoiceClientMessage,
  IWebVoiceServerMessage,
  WEB_VOICE_BYTES_PER_SECOND,
} from './webVoiceProtocol'

/** The part of a socket this needs, so it is tested without one. */
export interface IWebVoiceSocket {
  send(data: string | Buffer): void
  close(reason?: string): void
}

/** Audio kept while the engine connects. */
const MAX_BUFFERED_BYTES = 15 * WEB_VOICE_BYTES_PER_SECOND
/** A network that stalled delivers late, never more than was spoken. */
const AHEAD_ALLOWED_MS = 10_000

/** The audio of a call from a web page, as an {@link IVoiceMediaStream}. */
export class WebVoiceMediaStream implements IVoiceMediaStream {
  readonly format: VoiceAudioFormat = 'pcm16'

  private closed = false
  private startedAt = Date.now()
  private receivedBytes = 0
  private buffered: string[] = []
  private bufferedBytes = 0
  private audioListeners: ((audioBase64: string) => void)[] = []
  private closeListeners: (() => void)[] = []
  private drains = new Map<number, () => void>()
  private lastDrain = 0

  constructor(
    private socket: IWebVoiceSocket,
    readonly noiseReduction?: VoiceNoiseReduction,
  ) {}

  get isClosed(): boolean {
    return this.closed
  }

  onAudio(listener: (audioBase64: string) => void) {
    this.audioListeners.push(listener)
    const buffered = this.buffered
    this.buffered = []
    for (const audio of buffered) listener(audio)
  }
  /** A page has no keypad. */
  onDtmf(_listener: (digit: string) => void) {}
  onClose(listener: () => void) {
    if (this.closed) listener()
    else this.closeListeners.push(listener)
  }

  play(audioBase64: string) {
    if (!this.closed) this.socket.send(Buffer.from(audioBase64, 'base64'))
  }
  clear() {
    this.say({ type: 'clear' })
  }
  duck(on: boolean) {
    this.say({ type: 'duck', on })
  }
  hangup(reason?: string) {
    this.close(reason)
  }

  /** Resolves when the page has played everything sent to it. */
  waitForDrain(timeoutMs = 15_000): Promise<void> {
    if (this.closed) return Promise.resolve()
    return new Promise((resolve) => {
      const id = ++this.lastDrain
      const done = () => {
        clearTimeout(timer)
        this.drains.delete(id)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      this.drains.set(id, done)
      this.say({ type: 'drain', id })
    })
  }

  /** The page sent audio. */
  handleAudio(audio: Buffer) {
    if (this.closed || audio.length === 0 || audio.length % 2 !== 0) return
    this.receivedBytes += audio.length
    const spokenMs = (this.receivedBytes / WEB_VOICE_BYTES_PER_SECOND) * 1000
    if (spokenMs > Date.now() - this.startedAt + AHEAD_ALLOWED_MS) {
      // The model charges by the audio: a link is worth its time, not more.
      this.close('failed')
      return
    }
    const encoded = audio.toString('base64')
    if (this.audioListeners.length > 0) {
      for (const listener of this.audioListeners) listener(encoded)
    } else if (this.bufferedBytes + audio.length <= MAX_BUFFERED_BYTES) {
      this.bufferedBytes += audio.length
      this.buffered.push(encoded)
    }
  }

  /** The page sent something that is not audio. */
  handleText(raw: string) {
    let message: IWebVoiceClientMessage
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (message?.type === 'drained') this.drains.get(message.id)?.()
  }

  /** The connection closed. */
  handleClose() {
    this.close()
  }

  private say(message: IWebVoiceServerMessage) {
    if (!this.closed) this.socket.send(JSON.stringify(message))
  }

  private close(reason?: string) {
    if (this.closed) return
    this.closed = true
    this.socket.close(reason)
    for (const done of [...this.drains.values()]) done()
    for (const listener of this.closeListeners) listener()
  }
}
