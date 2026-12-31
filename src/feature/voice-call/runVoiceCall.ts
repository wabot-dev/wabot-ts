import { container, Container, DependencyContainer } from '@/core/injection'
import { IConstructor } from '@/core/generics'
import { Logger } from '@/core/logger'
import { Mindset } from '@/feature/mindset'
import { CurrentCall } from './CurrentCall'
import { IIncomingVoiceCall } from './IIncomingVoiceCall'
import { IVoiceMediaStream } from './IVoiceMediaStream'
import { VoiceBot } from './VoiceBot'
import { VoiceBotMetadataStore } from './metadata'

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

/** @internal The method of a voice controller that answers a call. */
export interface IVoiceCallTarget {
  controllerConstructor: IConstructor<any>
  functionName: string
  /** The container that the one of the call derives from. */
  container: DependencyContainer
}

/** Give a call to the method that answers it. Rejects if nobody could. @internal */
export async function handleVoiceCall(
  target: IVoiceCallTarget,
  call: IIncomingVoiceCall,
): Promise<void> {
  const callContainer = prepareVoiceContainer(target.container, call)
  for (const [token, instance] of call.injectInstances ?? []) {
    callContainer.registerInstance(token as any, instance)
  }
  const controller = callContainer.resolve<any>(target.controllerConstructor)
  await controller[target.functionName](call)
}

/** A call of a channel, from when it connects. Never rejects: it hangs up. @internal */
export async function runVoiceCall(
  target: IVoiceCallTarget,
  call: IIncomingVoiceCall,
): Promise<void> {
  callsInProgress.add(call.media)
  call.media.onClose(() => callsInProgress.delete(call.media))
  try {
    await handleVoiceCall(target, call)
  } catch (error) {
    const { controllerConstructor, functionName } = target
    logger.error(`Error in voice controller ${controllerConstructor.name}.${functionName}:`, error)
    // Nobody is going to answer: do not leave the person listening to nothing.
    call.media.hangup('failed')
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
