import { injectable } from '@/core/injection'
import { ConnectedChannel } from './ConnectedChannel'

/**
 * The connected channel that brought the message or the call being handled. Inject it in a
 * mindset, a tool or the controller to answer as that channel needs.
 */
@injectable()
export class CurrentChannel {
  private connected: ConnectedChannel | undefined

  /** @internal */
  static of(channel: ConnectedChannel): CurrentChannel {
    const current = new CurrentChannel()
    current.connected = channel
    return current
  }

  /** `undefined` when it came by a channel fixed in the code (`@telegram`, `@webVoice`). */
  get channel(): ConnectedChannel | undefined {
    return this.connected
  }

  /** The channel, for what only makes sense with one. Throws without it. */
  require(): ConnectedChannel {
    if (!this.connected) {
      throw new Error('This did not come by a connected channel (@connectable)')
    }
    return this.connected
  }
}
