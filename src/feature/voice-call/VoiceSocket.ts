import type { WebSocket } from 'ws'
import { Logger } from '@/core/logger'

/** The WebSocket by which a provider sends and gets the audio of a call. */
export interface IVoiceSocket {
  /** Text comes as a string. What arrived before anybody listened is given at once. */
  onMessage(listener: (data: string | Buffer) => void): void
  /** Called at once if it already closed. */
  onClose(listener: () => void): void
  send(data: string | Buffer): void
  /** `code` is a WebSocket close code. */
  close(code?: number): void
}

const CLOSE_TIMEOUT_MS = 1000
/** Far more than what arrives while it is found who the call is for. */
const MAX_WAITING_MESSAGES = 500
const POLICY_VIOLATION = 1008

const logger = new Logger('wabot:voice-socket')

/** @internal */
export class VoiceSocket implements IVoiceSocket {
  private listener: ((data: string | Buffer) => void) | undefined
  private waiting: (string | Buffer)[] = []
  private closeListeners: (() => void)[] = []
  private closed = false

  constructor(private ws: WebSocket) {
    ws.on('message', (data, isBinary) => {
      const message = isBinary ? (data as Buffer) : data.toString()
      if (this.listener) return this.listener(message)
      if (this.waiting.length < MAX_WAITING_MESSAGES) this.waiting.push(message)
      else this.close(POLICY_VIOLATION)
    })
    ws.on('close', () => {
      this.closed = true
      for (const listener of this.closeListeners) listener()
    })
    ws.on('error', ({ message }) => logger.warn('call socket error', { message }))
  }

  onMessage(listener: (data: string | Buffer) => void): void {
    this.listener = listener
    for (const message of this.waiting.splice(0)) listener(message)
  }

  onClose(listener: () => void): void {
    if (this.closed) listener()
    else this.closeListeners.push(listener)
  }

  send(data: string | Buffer): void {
    this.ws.send(data)
  }

  close(code?: number): void {
    this.ws.close(code)
    // One that does not answer to the close would hold the shutdown.
    setTimeout(() => this.ws.terminate(), CLOSE_TIMEOUT_MS).unref?.()
  }
}
