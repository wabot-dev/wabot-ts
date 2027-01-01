import { IConstructor } from '@/core/generics'
import { Idempotency } from '@/core/idempotency'
import { DependencyContainer } from '@/core/injection'
import { addLogContext, Logger, runWithLogContext } from '@/core/logger'
import { addCount, setSpanAttributes, withSpan } from '@/core/observability'
import { ChatResolver } from './ChatResolver'
import { trackTurn } from './chatTurns'
import { IChannelMessage } from './IChannelMessage'
import { IReceivedMessage } from './IReceivedMessage'
import { prepareChatContainer } from './prepareChatContainer'

/** The controller method that a channel's messages go to. */
export interface IChatTurnTarget {
  controllerConstructor: IConstructor<any>
  functionName: string
  /** The container that the one of each message derives from. */
  container: DependencyContainer
  /** Keeps the chats of the channel apart, see `IChatConnection.channelId`. */
  channelId?: string
}

const logger = new Logger('wabot:chat-controller')

/** Handle a message that a channel received. Logs what fails, and never rejects. */
export function runChatTurn(
  target: IChatTurnTarget,
  channelMessage: IChannelMessage,
): Promise<void> {
  const { container, controllerConstructor, functionName, channelId } = target
  const { idempotencyKey } = channelMessage
  const { channelName } = channelMessage.chatConnection

  // Inbound deduplication: when a channel tags a message with `idempotencyKey`
  // (a provider message id), skip duplicate deliveries — webhook retries would
  // otherwise re-run the whole chat turn. Registered by the project runner; if
  // absent (e.g. a bare harness) dedup is simply off.
  const idempotency = container.isRegistered(Idempotency, true)
    ? container.resolve(Idempotency)
    : null
  const idempotencyTtl = Number(process.env.WABOT_IDEMPOTENCY_TTL_SECONDS) || 3600

  return trackTurn(
    runWithLogContext({ channel: channelName, ...(channelId ? { channelId } : {}) }, async () => {
      if (
        idempotencyKey &&
        idempotency &&
        (await idempotency.alreadyProcessed(idempotencyKey, idempotencyTtl))
      ) {
        logger.trace(`Skipping duplicate inbound message ${idempotencyKey}`)
        return
      }

      addCount('wabot.chat.messages', 1, { channel: channelName })
      await withSpan('chat.turn', { 'wabot.channel': channelName }, async () => {
        try {
          await handleChatMessage(target, channelMessage)
        } catch (error) {
          // Release the key so a retry can reprocess a delivery that failed.
          if (idempotencyKey && idempotency) {
            await idempotency.forget(idempotencyKey).catch(() => {})
          }
          logger.error(
            `Error in chat controller ${controllerConstructor.name}.${functionName}:`,
            error,
          )
        }
      })
    }),
  )
}

/** Find or create the chat of a message and give it to the controller. Rejects if that fails. */
export async function handleChatMessage(
  { container, controllerConstructor, functionName, channelId }: IChatTurnTarget,
  channelMessage: IChannelMessage,
): Promise<void> {
  const chatConnection = channelId
    ? { ...channelMessage.chatConnection, channelId }
    : channelMessage.chatConnection
  const chat = await container.resolve(ChatResolver).resolve(chatConnection)
  addLogContext({ chatId: chat.id })
  setSpanAttributes({ 'wabot.chat_id': chat.id })

  const chatContainer = await prepareChatContainer(container, { chat, ...channelMessage })

  if (channelMessage.injectInstances) {
    for (const [token, instance] of channelMessage.injectInstances) {
      chatContainer.registerInstance(token, instance)
    }
  }

  const chatController = chatContainer.resolve(controllerConstructor)

  const receivedMessage: IReceivedMessage = {
    message: channelMessage.message,
    reply: channelMessage.reply,
  }

  await chatController[functionName](receivedMessage)
}
