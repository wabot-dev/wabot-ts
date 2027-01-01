import type { WebSocket } from 'ws'
import { Logger } from '@/core/logger'

const INTERNAL_ERROR = 1011

const logger = new Logger('wabot:voice-socket')

/**
 * Listen to a socket of a call. Anybody can connect to some of them, and nobody
 * catches what is thrown in an event: a message that makes the listener fail
 * ends its connection, and not the app.
 *
 * @internal
 */
export function onSocketMessage(ws: WebSocket, listener: (data: string) => void): void {
  let failed = false
  ws.on('message', (data) => {
    if (failed) return
    try {
      listener(data.toString())
    } catch (error) {
      failed = true
      logger.error('a message of a call could not be handled:', error)
      ws.close(INTERNAL_ERROR)
    }
  })
}
