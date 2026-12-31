import { container, Container } from '@/core/injection'
import { IConstructor } from '@/core/generics'
import { Logger } from '@/core/logger'
import { IVoiceChannel } from './IVoiceChannel'
import { VoiceControllerMetadataStore } from './metadata'
import { runVoiceCall } from './runVoiceCall'

const logger = new Logger('wabot:voice-controller')

/**
 * Boots voice controllers: resolves each channel, listens for incoming calls,
 * and dispatches each call to the controller method (which picks the VoiceBot).
 * With no argument, boots every `@voiceController`. Mirrors `runChatControllers`.
 */
export function runVoiceControllers(controllers?: IConstructor<any>[]): IVoiceChannel[] {
  const channels: IVoiceChannel[] = []
  const store = container.resolve(VoiceControllerMetadataStore)
  const targets = controllers ?? (store.getAllVoiceControllerConstructors() as IConstructor<any>[])

  for (const controllerCtor of targets) {
    const metadata = store.getVoiceControllerMetadata(controllerCtor)
    if (!metadata) continue

    for (const channelMetadata of metadata.channels) {
      const channelContainer = container.createChildContainer()
      channelContainer.register(Container, { useValue: channelContainer })
      if (channelMetadata.channelConfig) {
        channelContainer.register(channelMetadata.channelConfig.constructor as any, {
          useValue: channelMetadata.channelConfig,
        })
      }

      const channel = channelContainer.resolve<IVoiceChannel>(channelMetadata.channelConstructor)
      const { controllerConstructor, functionName } = channelMetadata
      const target = { controllerConstructor, functionName, container: channelContainer }
      channel.listen((call) => runVoiceCall(target, call))

      channel.connect()
      channels.push(channel)
    }
  }
  return channels
}

/** Take no more calls. Those in progress go on: see `drainVoiceCalls`. */
export function stopVoiceControllers(channels: IVoiceChannel[]): void {
  for (const channel of channels) {
    try {
      channel.disconnect()
    } catch (error) {
      logger.error('Error disconnecting voice channel:', error)
    }
  }
}
