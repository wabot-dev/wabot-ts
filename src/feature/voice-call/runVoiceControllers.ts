import { container, Container, DependencyContainer } from '@/core/injection'
import { IConstructor } from '@/core/generics'
import { Logger } from '@/core/logger'
import { Mindset } from '@/feature/mindset'
import { CurrentCall } from './CurrentCall'
import { IIncomingVoiceCall } from './IIncomingVoiceCall'
import { IVoiceChannel } from './IVoiceChannel'
import { IVoiceMediaStream } from './IVoiceMediaStream'
import { VoiceBot } from './VoiceBot'
import { VoiceBotMetadataStore, VoiceControllerMetadataStore } from './metadata'

const logger = new Logger('wabot:voice-controller')

const callsInProgress = new Set<IVoiceMediaStream>()

/**
 * Builds a per-call child container and registers a VoiceBot (bound to the right
 * Mindset) under each `@voiceBot` injection token — the voice analogue of
 * `prepareChatContainer`.
 */
function prepareVoiceContainer(
  parent: DependencyContainer,
  call: IIncomingVoiceCall,
): DependencyContainer {
  const callContainer = parent.createChildContainer()
  callContainer.register(Container, { useValue: callContainer })
  callContainer.registerInstance(CurrentCall, CurrentCall.of(call.connection))

  const voiceBots = container.resolve(VoiceBotMetadataStore).getVoiceBotsMetadata()
  for (const metadata of voiceBots) {
    callContainer.beforeResolution(metadata.constructor, () => {
      const subContainer = callContainer.createChildContainer()
      subContainer.register(Mindset, { useClass: metadata.mindsetConstructor })
      const voiceBot = subContainer.resolve(VoiceBot)
      callContainer.register(metadata.injectionToken, { useValue: voiceBot })
    })
  }
  return callContainer
}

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
      channel.listen(async (call: IIncomingVoiceCall) => {
        callsInProgress.add(call.media)
        call.media.onClose(() => callsInProgress.delete(call.media))
        try {
          const callContainer = prepareVoiceContainer(channelContainer, call)
          if (call.injectInstances) {
            for (const [token, instance] of call.injectInstances) {
              callContainer.registerInstance(token as any, instance)
            }
          }
          const controller = callContainer.resolve<any>(channelMetadata.controllerConstructor)
          await controller[channelMetadata.functionName](call)
        } catch (error) {
          logger.error(
            `Error in voice controller ${channelMetadata.controllerConstructor.name}.${channelMetadata.functionName}:`,
            error,
          )
          // Nobody is going to answer: do not leave the person listening to nothing.
          call.media.hangup('failed')
        }
      })

      channel.connect()
      channels.push(channel)
    }
  }
  return channels
}

/** Take no more calls. Those in progress go on: see {@link drainVoiceCalls}. */
export function stopVoiceControllers(channels: IVoiceChannel[]): void {
  for (const channel of channels) {
    try {
      channel.disconnect()
    } catch (error) {
      logger.error('Error disconnecting voice channel:', error)
    }
  }
}

/** Wait for the calls in progress to end, and hang up those that last more than `graceMs`. */
export async function drainVoiceCalls(graceMs: number): Promise<void> {
  if (callsInProgress.size === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const ended = Promise.all(
    [...callsInProgress].map((media) => new Promise<void>((resolve) => media.onClose(resolve))),
  )
  const expired = new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)))
  await Promise.race([ended, expired])
  clearTimeout(timer)
  if (callsInProgress.size === 0) return
  logger.warn(`Hanging up ${callsInProgress.size} call(s) in progress to shut down`)
  for (const media of [...callsInProgress]) media.hangup('shutdown')
}
