import { CustomError } from '@/core/error'
import { container, DependencyContainer, singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import { BehaviorNotPublishedError } from '@/feature/behavior'
import { WebSocketRoutes } from '@/feature/http'
import {
  IIncomingVoiceCall,
  IVoiceCallTarget,
  IVoiceSocket,
  runVoiceCall,
  VoiceSocket,
} from '@/feature/voice-call'
import { limitCall } from '@/feature/voice-call/limitCall'
import { ActiveChannels, CONNECTED_CHANNELS_ROUTE } from './ActiveChannels'
import { channelInstances } from './channelInstances'
import { ConnectableMetadataStore } from './ConnectableMetadataStore'
import { ConnectedChannel } from './ConnectedChannel'
import { ConnectedChannelRepository } from './ConnectedChannelRepository'
import {
  IActiveVoiceChannel,
  IChannelAnswer,
  IChannelRequest,
  isVoiceKind,
  IVoiceChannelKind,
} from './IChannelKind'

const MAX_AUDIO_MESSAGE = 64 * 1024
const DEFAULT_MAX_SECONDS = 10 * 60
/** WebSocket close code: the endpoint does not accept what it got. */
const POLICY_VIOLATION = 1008

const logger = new Logger('wabot:connected-channels')

/**
 * Gets the calls of the connected channels: what to answer to the provider
 * when one comes in, and then its audio.
 *
 * @internal
 */
@singleton()
export class CallReceiver {
  /** The container that the one of each call derives from. */
  baseContainer: DependencyContainer = container

  private closeRoutes: (() => void)[] = []
  private stopped = false

  constructor(
    private repository: ConnectedChannelRepository,
    private connectables: ConnectableMetadataStore,
    private active: ActiveChannels,
    private webSocketRoutes: WebSocketRoutes,
  ) {}

  /** Take the audio of the calls, by one path for each kind. */
  mount(): void {
    const kinds = this.connectables.getAll().flatMap(({ channels }) => channels)
    for (const kind of new Set(kinds.filter(isVoiceKind).map(({ kind }) => kind))) {
      const path = `${CONNECTED_CHANNELS_ROUTE}/${kind}/`
      const close = this.webSocketRoutes.add(path, { maxPayload: MAX_AUDIO_MESSAGE }, (ws, req) => {
        const key = (req.url ?? '').split('?')[0].slice(path.length)
        void this.connect(kind, key, new VoiceSocket(ws))
      })
      this.closeRoutes.push(close)
    }
  }

  /** What to tell the provider that announces a call. */
  async answer(
    channel: ConnectedChannel,
    kind: IVoiceChannelKind,
    request: IChannelRequest,
  ): Promise<IChannelAnswer> {
    if (channel.status === 'paused') return kind.decline(this.unavailable(channel))
    try {
      if (this.stopped) {
        throw new CustomError({ httpCode: 503, message: 'The app is shutting down' })
      }
      await channelInstances(channel)
      const answer = await kind.answer(this.open(channel, kind), request)
      await this.active.noteWorking(channel, { receives: true })
      return answer
    } catch (error) {
      if (error instanceof BehaviorNotPublishedError) {
        logger.warn(`The channel ${channel.id} cannot take calls yet: ${error.message}`)
        return kind.decline(this.unavailable(channel))
      }
      if (error instanceof CustomError && error.httpCode === 401) throw error // not the provider
      await this.active.noteFailure(channel.id, error)
      const unavailable = this.unavailable(channel)
      // An error lets the provider do what it has for them, like another URL.
      if (!unavailable) throw error
      logger.error(`The channel ${channel.id} could not take a call:`, error)
      return kind.decline(unavailable)
    }
  }

  /** The audio of a call. Never rejects: it closes the socket. */
  async connect(kindName: string, key: string, socket: IVoiceSocket): Promise<void> {
    try {
      const channel = await this.repository.findOneByKey(key)
      const kind = channel && this.connectables.getKind(channel.to, channel.kind)
      if (!channel || !kind || !isVoiceKind(kind) || kind.kind !== kindName) {
        throw new Error('no channel is connected here')
      }
      const call = await kind.connect(this.open(channel, kind), socket)
      await runVoiceCall(...(await this.prepare(channel, call)))
    } catch (error) {
      logger.warn(`Refused the audio of a call: ${error instanceof Error ? error.message : error}`)
      socket.close(POLICY_VIOLATION)
    }
  }

  /** A call as `runVoiceCall` takes it, with the time it may last already running. */
  async prepare(
    channel: ConnectedChannel,
    call: IIncomingVoiceCall,
  ): Promise<[IVoiceCallTarget, IIncomingVoiceCall]> {
    const instances = await channelInstances(channel)
    const connectable = this.connectables.get(channel.to)!
    const { controllerConstructor, functionName, maxSeconds = DEFAULT_MAX_SECONDS } = connectable
    limitCall(call.media, maxSeconds)
    return [
      { controllerConstructor, functionName, container: this.baseContainer },
      {
        ...call,
        connection: { ...call.connection, channelId: channel.id, metadata: channel.metadata },
        injectInstances: [...(call.injectInstances ?? []), ...instances],
      },
    ]
  }

  /** Take no more calls. Those in progress go on: see `drainVoiceCalls`. */
  stop(): void {
    this.stopped = true
    for (const close of this.closeRoutes.splice(0)) close()
  }

  private open(channel: ConnectedChannel, kind: IVoiceChannelKind): IActiveVoiceChannel {
    const opened = this.active.open(channel, kind)
    return {
      ...opened,
      audioUrl: opened.webhook.url.replace(/^http/, 'ws'),
      unavailable: this.unavailable(channel),
    }
  }

  private unavailable(channel: ConnectedChannel) {
    return this.connectables.get(channel.to)?.unavailable
  }
}
