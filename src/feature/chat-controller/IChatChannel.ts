import { IChannelMessage } from './IChannelMessage'

export interface IChatChannel {
  listen(callback: (received: IChannelMessage) => Promise<void>): void
  /**
   * Start receiving messages. A channel that holds a connection open may return
   * a promise that lasts as long as it does: nobody waits for it, and when it
   * rejects (a wrong token, a lost connection) the runner logs it and calls
   * `connect()` again later. Never leave that promise floating: an unhandled
   * rejection stops the whole process.
   */
  connect(): void | Promise<void>
  /** Stop receiving messages. It may be followed by another `connect()`. */
  disconnect(): void | Promise<void>
}
