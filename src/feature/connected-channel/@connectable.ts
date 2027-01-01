import { IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import { ConnectableMetadataStore } from './ConnectableMetadataStore'
import { IChannelKind, IUnavailableMessage, IVoiceChannelKind } from './IChannelKind'

export interface IConnectableConfig {
  /** Stable: it is stored with each channel that is connected here. */
  name: string
  /** The kinds of channel to offer. Users cannot connect any other. */
  channels: IChannelKind[]
}

/** For the calls of a `@voiceController`. */
export interface IVoiceConnectableConfig {
  /** Stable: it is stored with each channel that is connected here. */
  name: string
  /** The kinds of channel to offer. Users cannot connect any other. */
  channels: IVoiceChannelKind[]
  /** Hang up the calls that last more (600). Whoever connects the number pays for each minute. */
  maxSeconds?: number
  /**
   * What the caller hears when nobody can take the call: the channel is paused
   * or failing, or the bot cannot start. Without it, the provider decides.
   */
  unavailable?: IUnavailableMessage
}

/**
 * Let users connect their own channels to this method of a `@chatController`
 * or, for calls, of a `@voiceController`, at run time and of the kinds given
 * here. The app offers it through `ConnectedChannels`.
 *
 * ```typescript
 * @connectable({ name: 'support', channels: [telegramChannel()] })
 * async onMessage(ctx: IReceivedMessage) { ... }
 * ```
 */
export function connectable(config: IConnectableConfig | IVoiceConnectableConfig) {
  return function (target: object, propertyKey: string | symbol) {
    container.resolve(ConnectableMetadataStore).save({
      ...config,
      controllerConstructor: target.constructor as IConstructor<any>,
      functionName: propertyKey.toString(),
    })
  }
}
