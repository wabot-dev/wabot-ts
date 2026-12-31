import { container } from '@/core/injection'
import { Logger } from '@/core/logger'
import { Secrets } from '@/core/secrets'
import { ControllerMetadataStore } from '@/feature/chat-controller'
import { ExpressProvider } from '@/feature/express'
import { VoiceControllerMetadataStore } from '@/feature/voice-call'
import { POLLING } from './ActiveChannels'
import { ChannelReceiver } from './ChannelReceiver'
import { ConnectableMetadataStore } from './ConnectableMetadataStore'
import { ConnectedChannelRepository } from './ConnectedChannelRepository'
import { IConnectableKind, isVoiceKind } from './IChannelKind'

const logger = new Logger('wabot:connected-channels')

/**
 * Start receiving the messages and calls of the channels that users connected. Returns
 * how to stop, or `null` if the app has no `@connectable`. `run()` calls it.
 */
export function startConnectedChannels(): (() => Promise<void>) | null {
  const connectables = container.resolve(ConnectableMetadataStore).getAll()
  if (connectables.length === 0) return null

  const chat = container.resolve(ControllerMetadataStore)
  const voice = container.resolve(VoiceControllerMetadataStore)
  for (const { name, channels, controllerConstructor } of connectables) {
    const calls = channels.some(isVoiceKind)
    const metadata = calls
      ? voice.getVoiceControllerMetadata(controllerConstructor)
      : chat.getChatControllerMetadata(controllerConstructor)
    if (metadata) continue
    throw new Error(
      `@connectable({ name: '${name}' }) is in ${controllerConstructor.name}, which has no ` +
        (calls ? '@voiceController()' : '@chatController()'),
    )
  }
  if (!container.resolve(Secrets).ready) {
    logger.warn(
      'WABOT_SECRETS_KEY is not set, so nobody can connect a channel: its credentials are stored sealed (openssl rand -base64 32)',
    )
  }

  const receiver = container.resolve(ChannelReceiver)
  const expressProvider = container.resolve(ExpressProvider)
  receiver.mount(expressProvider.getExpress())
  expressProvider.listen()

  // The app starts without waiting for it, and even if the database fails.
  resumeStored(receiver).catch((error) => {
    logger.error('Could not read the connected channels:', error)
  })
  return () => receiver.stop()
}

/** Poll for the channels that receive so, and warn about those that do not receive here. */
async function resumeStored(receiver: ChannelReceiver): Promise<void> {
  const connectables = container.resolve(ConnectableMetadataStore)
  const repository = container.resolve(ConnectedChannelRepository)

  let polling = false
  for (const { to, kind: name, receivesAt, count } of await repository.countByOrigin()) {
    const kind = connectables.getKind(to, name)
    if (!kind) {
      logger.warn(
        `${count} '${name}' channel(s) are connected to '${to}', which no longer offers them: they do not receive`,
      )
      continue
    }
    const origin = originOf(receiver, kind)
    if (receivesAt === origin) {
      polling ||= origin === POLLING
    } else if (receivesAt) {
      // Never move them by itself: a development copy of the app with the
      // production database would take every customer's channel.
      logger.warn(
        `${count} '${name}' channel(s) of '${to}' receive at ${receivesAt}, not here (${origin ?? 'no public https address'}): ConnectedChannels.resume(id) moves one`,
      )
    }
  }
  if (!polling) return

  for (const channel of await repository.findByReceivesAt(POLLING)) {
    const kind = connectables.getKind(channel.to, channel.kind)
    if (!kind || isVoiceKind(kind) || !kind.poll) continue
    await receiver.startPolling(channel, kind).catch((error) => {
      logger.error(`Could not start the channel ${channel.id}:`, error)
    })
  }
}

function originOf(receiver: ChannelReceiver, kind: IConnectableKind) {
  try {
    return receiver.origin(kind)
  } catch {
    return undefined
  }
}
