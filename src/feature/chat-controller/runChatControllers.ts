import { IConstructor } from '@/core/generics'
import { container, Container } from '@/core/injection'
import { Logger } from '@/core/logger'
import { IChannelMessage } from './IChannelMessage'
import { IChatChannel } from './IChatChannel'
import { keepConnected, stopKeepingConnected } from './keepConnected'
import { ControllerMetadataStore } from './metadata'
import { runChatTurn } from './runChatTurn'

const logger = new Logger('wabot:chat-controller')

export function runChatControllers(controllers: IConstructor<any>[]): IChatChannel[] {
  const metadataStore = container.resolve(ControllerMetadataStore)
  const channels: IChatChannel[] = []

  for (const controllerCtor of controllers) {
    const chatControllerMetadata = metadataStore.getChatControllerMetadata(controllerCtor)
    if (!chatControllerMetadata) {
      continue
    }
    for (const channelMetadata of chatControllerMetadata.channels) {
      const channelContainer = container.createChildContainer()
      channelContainer.register(Container, { useValue: channelContainer })
      if (channelMetadata.channelConfig) {
        channelContainer.register(channelMetadata.channelConfig.constructor as any, {
          useValue: channelMetadata.channelConfig,
        })
      }
      const channel = channelContainer.resolve(channelMetadata.channelConstructor)
      channel.listen((channelMessage: IChannelMessage) =>
        runChatTurn(
          {
            controllerConstructor: channelMetadata.controllerConstructor,
            functionName: channelMetadata.functionName,
            container: channelContainer,
            channelId: channelMetadata.channelId,
          },
          channelMessage,
        ),
      )

      keepConnected(
        channel,
        `${channelMetadata.channelConstructor.name} of ${controllerCtor.name}.${channelMetadata.functionName}`,
      )
      channels.push(channel)
    }
  }

  return channels
}

/**
 * Disconnect chat channels so no new inbound messages are delivered. Used
 * during graceful shutdown; errors are logged but never thrown, so one channel
 * failing to disconnect does not block the others.
 */
export async function stopChatControllers(channels: IChatChannel[]): Promise<void> {
  await Promise.all(
    channels.map(async (channel) => {
      try {
        await stopKeepingConnected(channel)
      } catch (error) {
        logger.error('Error disconnecting chat channel:', error)
      }
    }),
  )
}
