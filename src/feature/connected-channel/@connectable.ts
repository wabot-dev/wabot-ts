import { IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import { ConnectableMetadataStore } from './ConnectableMetadataStore'
import { IChannelKind } from './IChannelKind'

export interface IConnectableConfig {
  /** Stable: it is stored with each channel that is connected here. */
  name: string
  /** The kinds of channel to offer. Users cannot connect any other. */
  channels: IChannelKind[]
}

/**
 * Let users connect their own channels to this method of a `@chatController`,
 * at run time and of the kinds given here. The app offers it through
 * `ConnectedChannels`.
 *
 * ```typescript
 * @connectable({ name: 'support', channels: [telegramChannel()] })
 * async onMessage(ctx: IReceivedMessage) { ... }
 * ```
 */
export function connectable(config: IConnectableConfig) {
  return function (target: object, propertyKey: string | symbol) {
    container.resolve(ConnectableMetadataStore).save({
      ...config,
      controllerConstructor: target.constructor as IConstructor<any>,
      functionName: propertyKey.toString(),
    })
  }
}
