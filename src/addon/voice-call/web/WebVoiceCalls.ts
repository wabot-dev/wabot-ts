import { randomUUID } from 'node:crypto'

import { Env } from '@/core/env'
import { injectable } from '@/core/injection'
import { Secrets } from '@/core/secrets'
import { publicUrl } from '@/feature/http'
import { VoiceControllerMetadataStore } from '@/feature/voice-call'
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
  /** The app hangs up after this time. Default 10 minutes. */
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
export class WebVoiceCalls {
  constructor(
    private secrets: Secrets,
    private env: Env,
    private store: VoiceControllerMetadataStore,
  ) {}

  async create(options: ICreateWebVoiceCallOptions): Promise<IWebVoiceCallLink> {
    if (!options.caller) throw new Error('WebVoiceCalls.create: caller is required')
    const maxSeconds = positive('maxSeconds', options.maxSeconds ?? DEFAULT_MAX_SECONDS)
    const ttlSeconds = positive('ttlSeconds', options.ttlSeconds ?? DEFAULT_TTL_SECONDS)
    const path = this.pathOf(options.path)
    const grant: IWebVoiceGrant = {
      id: randomUUID(),
      caller: options.caller,
      auth: options.auth,
      metadata: options.metadata,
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

  private pathOf(asked?: string): string {
    const paths: string[] = []
    for (const controller of this.store.getAllVoiceControllerConstructors()) {
      const metadata = this.store.getVoiceControllerMetadata(controller)
      for (const { channelConfig } of metadata?.channels ?? []) {
        if (channelConfig instanceof WebVoiceConfig) paths.push(channelConfig.path)
      }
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

/** A link for one channel does not work in another. */
function contextOf(path: string): string {
  return `web-voice:${path}`
}

function positive(name: string, value: number): number {
  if (value > 0 && Number.isFinite(value)) return value
  throw new Error(`WebVoiceCalls.create: ${name} must be a positive number of seconds`)
}
