import type { WebSocket } from 'ws'
import { Logger } from '@/core/logger'

const CLOSE_TIMEOUT_MS = 1000
const INTERNAL_ERROR = 1011

const logger = new Logger('wabot:voice-socket')

/**
 * Listen to a socket of a call. Anybody can connect to some of them, and nobody
 * catches what is thrown in an event: a message that makes the listener fail
 * ends its connection, and not the app.
 *
 * @internal
 */
export function onSocketMessage(ws: WebSocket, listener: (data: string | Buffer) => void): void {
  let failed = false
  ws.on('message', (data, isBinary) => {
    if (failed) return
    try {
      listener(isBinary ? (data as Buffer) : data.toString())
    } catch (error) {
      failed = true
      logger.error('a message of a call could not be handled:', error)
      closeSocket(ws, INTERNAL_ERROR)
    }
  })
}

/** @internal */
export function closeSocket(ws: WebSocket, code?: number): void {
  ws.close(code)
  // One that does not answer to the close would hold the shutdown.
  setTimeout(() => ws.terminate(), CLOSE_TIMEOUT_MS).unref?.()
}
