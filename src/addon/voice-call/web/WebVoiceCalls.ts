import { randomUUID } from 'node:crypto'

import { Env } from '@/core/env'
import type { IConstructor } from '@/core/generics'
import { container, injectable } from '@/core/injection'
import { Secrets } from '@/core/secrets'
import { BEHAVIOR_CALL_LINKS, type IBehaviorCallLinks } from '@/feature/behavior'
import { testCallInstances } from '@/feature/behavior/testCallInstances'
import {
  ConnectableMetadataStore,
  ConnectedChannel,
  ConnectedChannelRepository,
  IConnectableMetadata,
  isVoiceKind,
} from '@/feature/connected-channel'
import { channelInstances } from '@/feature/connected-channel/channelInstances'
import { publicUrl } from '@/feature/http'
import { VoiceBotMetadataStore, VoiceControllerMetadataStore } from '@/feature/voice-call'
import { WebVoiceConfig } from './WebVoiceConfig'
import { WEB_VOICE_LINK_PARAMETER, WebVoiceRefusal } from './webVoiceProtocol'

const DEFAULT_MAX_SECONDS = 10 * 60
const DEFAULT_TTL_SECONDS = 60
/** Servers and proxies refuse longer addresses. */
const MAX_URL_LENGTH = 6000

export interface ICreateWebVoiceCallOptions {
  /** Who calls, e.g. the user's id: `connection.from` of the call. */
  caller: string
  /** Who the tools act for: what `Auth` gives them in this call. */
  auth?: object
  /** Anything else the controller, the mindset or the tools need: `connection.metadata`. */
  metadata?: Record<string, string>
  /**
   * A number that a user connected (`@connectable`), to try its bot from a page:
   * the call is answered as if it came by it, and `CurrentChannel` is that channel.
   * It works with a paused one too. Check first that the user may use it.
   */
  channelId?: string
  /** The app hangs up after this time. Default the one of the channel, or 10 minutes. */
  maxSeconds?: number
  /** How long the link waits to be used. Default 1 minute. */
  ttlSeconds?: number
  /** The `path` of the `@webVoice` that answers. Needed only if there are several. */
  path?: string
}

/** A link to make one call, before it expires. */
export interface IWebVoiceCallLink {
  callId: string
  /** Give it to `startVoiceCall` in the page. Whoever has it can make the call. */
  url: string
  expiresAt: Date
  maxSeconds: number
}

/** What a link allows, sealed into it: nothing is stored. */
export interface IWebVoiceGrant {
  id: string
  caller: string
  auth?: object
  metadata?: Record<string, string>
  channelId?: string
  /** A version to try, instead of what a channel answers with. */
  behavior?: { id: string; version: number }
  maxSeconds: number
  expiresAt: number
}

/** Why a link does not work. */
export class WebVoiceLinkError extends Error {
  constructor(readonly code: WebVoiceRefusal) {
    super(code)
    this.name = 'WebVoiceLinkError'
  }
}

/**
 * Lets a person talk to a voice bot from a web page. The app decides who may
 * call, and gives them a link that works once; the page passes it to
 * `startVoiceCall` (`@wabot-dev/framework/voice-client`).
 *
 * ```typescript
 * @onPost('/voice-calls')
 * @jwtGuard()
 * async create() {
 *   const user = this.auth.require()
 *   const { url } = await this.calls.create({ caller: user.id, auth: user })
 *   return { url }
 * }
 * ```
 *
 * The link is sealed with `WABOT_SECRETS_KEY`: the page cannot read or change
 * what it says.
 */
@injectable()
export class WebVoiceCalls implements IBehaviorCallLinks {
  constructor(
    private secrets: Secrets,
    private env: Env,
    private store: VoiceControllerMetadataStore,
  ) {}

  async create(options: ICreateWebVoiceCallOptions): Promise<IWebVoiceCallLink> {
    if (!options.caller) throw new Error('WebVoiceCalls.create: caller is required')
    const { channelId } = options
    const answers = channelId === undefined ? undefined : await this.answererOf(channelId)
    return this.link(
      { ...options, behavior: undefined }, // options may come from a request
      answers && { ...answers, controllers: [answers.controllerConstructor] },
    )
  }

  /** @internal For `Behaviors.testCall`. */
  async createTest({
    mindset,
    caller = 'test',
    ...options
  }: Parameters<IBehaviorCallLinks['createTest']>[0]): Promise<IWebVoiceCallLink> {
    const controllers = container
      .resolve(VoiceBotMetadataStore)
      .getVoiceBotsMetadata()
      .filter(({ mindsetConstructor }) => mindsetConstructor === mindset)
      .map((bot) => bot.constructor as IConstructor<any>)
    return this.link({ ...options, caller }, { controllers })
  }

  private link(
    options: ICreateWebVoiceCallOptions & Pick<IWebVoiceGrant, 'behavior'>,
    answers?: IAnswerer,
  ): IWebVoiceCallLink {
    const maxSeconds = positive(
      'maxSeconds',
      options.maxSeconds ?? answers?.maxSeconds ?? DEFAULT_MAX_SECONDS,
    )
    const ttlSeconds = positive('ttlSeconds', options.ttlSeconds ?? DEFAULT_TTL_SECONDS)
    const path = this.pathOf(options.path, answers)
    const { caller, auth, metadata, channelId, behavior } = options
    const grant: IWebVoiceGrant = {
      id: randomUUID(),
      caller,
      auth,
      metadata,
      channelId,
      behavior,
      maxSeconds,
      expiresAt: Date.now() + ttlSeconds * 1000,
    }
    const sealed = this.secrets.seal(JSON.stringify(grant), { context: contextOf(path) })
    const origin = publicUrl(this.env).replace(/^http/, 'ws')
    const url = `${origin}${path}?${WEB_VOICE_LINK_PARAMETER}=${sealed}`
    if (url.length > MAX_URL_LENGTH) {
      throw new Error(
        'WebVoiceCalls.create: auth and metadata do not fit in a link. Put ids in them, ' +
          'and read the rest in the tools',
      )
    }
    return { callId: grant.id, url, expiresAt: new Date(grant.expiresAt), maxSeconds }
  }

  /** @internal What a link allows. Throws {@link WebVoiceLinkError} if it does not work. */
  grantOf(sealed: string | null, path: string): IWebVoiceGrant {
    let grant: IWebVoiceGrant
    try {
      const opened = this.secrets.open(sealed ?? '', { context: contextOf(path) })
      grant = JSON.parse(opened.reveal())
    } catch {
      throw new WebVoiceLinkError('LINK_INVALID')
    }
    if (grant.expiresAt < Date.now()) throw new WebVoiceLinkError('LINK_EXPIRED')
    return grant
  }

  /** @internal The connected channel of a link, as it is now. */
  async channelOf({ channelId }: IWebVoiceGrant): Promise<ConnectedChannel | undefined> {
    if (channelId === undefined) return undefined
    return container.resolve(ConnectedChannelRepository).findOrThrow(channelId)
  }

  /** @internal What a call has to inject, for its channel or the version to try. */
  async instancesOf(
    { behavior }: IWebVoiceGrant,
    channel: ConnectedChannel | undefined,
  ): Promise<[unknown, unknown][]> {
    if (behavior) return testCallInstances(behavior)
    return channel ? channelInstances(channel) : []
  }

  /** The method that answers the calls of a connected channel. */
  private async answererOf(channelId: string): Promise<IConnectableMetadata> {
    const channel = await container.resolve(ConnectedChannelRepository).findOrThrow(channelId)
    const connectables = container.resolve(ConnectableMetadataStore)
    const connectable = connectables.get(channel.to)
    const kind = connectables.getKind(channel.to, channel.kind)
    if (!connectable || !kind || !isVoiceKind(kind)) {
      throw new Error(`WebVoiceCalls.create: the channel ${channelId} is not for calls`)
    }
    await channelInstances(channel) // refuses one that nobody answers yet
    return connectable
  }

  private pathOf(asked?: string, answers?: IAnswerer): string {
    const paths: string[] = []
    for (const controller of this.store.getAllVoiceControllerConstructors()) {
      if (answers && !answers.controllers.includes(controller as IConstructor<any>)) continue
      const metadata = this.store.getVoiceControllerMetadata(controller)
      for (const { channelConfig, functionName } of metadata?.channels ?? []) {
        if (answers?.functionName && answers.functionName !== functionName) continue
        if (channelConfig instanceof WebVoiceConfig) paths.push(channelConfig.path)
      }
    }
    if (answers && paths.length === 0) {
      const { controllers, functionName } = answers
      const where = controllers.map(({ name }) => name).join(', ') || 'a @voiceController'
      throw new Error(
        `Calls from a page: add @webVoice() to ${where}${functionName ? `.${functionName}` : ''}, ` +
          'the method that answers them',
      )
    }
    const declared = paths.length ? `Declared: ${paths.join(', ')}` : 'None is declared'
    if (asked !== undefined) {
      if (paths.includes(asked)) return asked
      throw new Error(`No @webVoice has the path ${asked}. ${declared}`)
    }
    if (paths.length === 1) return paths[0]
    throw new Error(
      paths.length
        ? `Say which @webVoice answers: WebVoiceCalls.create({ path }). ${declared}`
        : 'WebVoiceCalls.create needs a @webVoice method in a @voiceController',
    )
  }
}

/** Where a call must be answered. */
interface IAnswerer {
  controllers: IConstructor<any>[]
  /** Any of its methods, without it. */
  functionName?: string
  maxSeconds?: number
}

container.register(BEHAVIOR_CALL_LINKS, { useToken: WebVoiceCalls })

/** A link for one channel does not work in another. */
function contextOf(path: string): string {
  return `web-voice:${path}`
}

function positive(name: string, value: number): number {
  if (value > 0 && Number.isFinite(value)) return value
  throw new Error(`WebVoiceCalls.create: ${name} must be a positive number of seconds`)
}
