import { Logger } from '@/core/logger'
import { IChatChannel } from './IChatChannel'

const FIRST_RETRY_MS = 5_000
const MAX_RETRY_MS = 5 * 60_000

const logger = new Logger('wabot:chat-controller')

export type IConnection = Pick<IChatChannel, 'connect' | 'disconnect'>

/** What to cancel when a channel is disconnected. */
const connections = new WeakMap<IConnection, { retry?: ReturnType<typeof setTimeout> }>()

/**
 * Connect a channel and keep it connected: when its connection fails, now or
 * hours later, log it and connect again, waiting longer after each failure in a
 * row (5 s up to 5 min). One broken channel affects neither the process nor the
 * other channels, and it recovers by itself from what is temporary, such as
 * Telegram refusing a second poller while the previous version of the app is
 * still running.
 *
 * What `connect()` throws synchronously the first time is a mistake in the
 * configuration found at startup, and is thrown to the caller.
 */
export function keepConnected(channel: IConnection, name: string): void {
  const connection: { retry?: ReturnType<typeof setTimeout> } = {}
  connections.set(channel, connection)

  const watch = (connected: void | Promise<void>, failures: number) => {
    const startedAt = Date.now()
    Promise.resolve(connected).catch((error) => {
      if (connections.get(channel) !== connection) return // disconnected meanwhile
      // A connection that lasted starts the count again.
      const inARow = Date.now() - startedAt > MAX_RETRY_MS ? 0 : failures
      const delay = Math.min(FIRST_RETRY_MS * 2 ** inARow, MAX_RETRY_MS)
      logger.error(`Channel ${name} is not connected, retrying in ${delay / 1000}s:`, error)
      connection.retry = setTimeout(
        () => watch(new Promise((resolve) => resolve(channel.connect())), inARow + 1),
        delay,
      )
    })
  }
  watch(channel.connect(), 0)
}

/** Disconnect a channel and stop trying to connect it. */
export async function stopKeepingConnected(channel: IConnection): Promise<void> {
  clearTimeout(connections.get(channel)?.retry)
  connections.delete(channel)
  await channel.disconnect()
}
