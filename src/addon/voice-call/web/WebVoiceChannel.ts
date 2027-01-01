import type { IncomingMessage } from 'node:http'
import type { WebSocket } from 'ws'

import { Auth } from '@/core/auth'
import { Idempotency } from '@/core/idempotency'
import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { ExpressProvider } from '@/feature/express'
import { WebSocketRoutes } from '@/feature/http'
import { IIncomingVoiceCall, IVoiceChannel } from '@/feature/voice-call'
import { onSocketMessage } from '@/feature/voice-call/onSocketMessage'
import { IWebVoiceGrant, WebVoiceCalls, WebVoiceLinkError } from './WebVoiceCalls'
import { webVoiceChannelName } from './webVoiceChannelName'
import { WebVoiceConfig } from './WebVoiceConfig'
import { WebVoiceMediaStream } from './WebVoiceMediaStream'
import {
  IWebVoiceServerMessage,
  WEB_VOICE_LINK_PARAMETER,
  WEB_VOICE_REFUSED,
  WEB_VOICE_WORKLET,
} from './webVoiceProtocol'
import { WEB_VOICE_WORKLET_SOURCE } from './webVoiceWorklet'

/** The page sends some 40 ms of audio in each message. */
const MAX_MESSAGE = 64 * 1024
/** The page always sends audio, silence too: without any, it is gone. */
const SILENT_PAGE_MS = 20_000
const CLOSE_TIMEOUT_MS = 1000
const NORMAL_CLOSURE = 1000
const INTERNAL_ERROR = 1011
/** What fits in the reason of a WebSocket close. */
const MAX_REASON_BYTES = 123

/**
 * Calls from a web page as an {@link IVoiceChannel}: the page sends the
 * microphone and plays the bot over one WebSocket. The link it connects with
 * says who calls (see {@link WebVoiceCalls}).
 */
@injectable()
export class WebVoiceChannel implements IVoiceChannel {
  private logger = new Logger('wabot:web-voice-channel')
  private closeRoute?: () => void

  constructor(
    private config: WebVoiceConfig,
    private expressProvider: ExpressProvider,
    private webSocketRoutes: WebSocketRoutes,
    private calls: WebVoiceCalls,
    private idempotency: Idempotency,
  ) {}

  listen(callback: (call: IIncomingVoiceCall) => Promise<void>): void {
    const { path } = this.config
    // A file and not a `blob:`, so a page with a Content-Security-Policy takes it.
    this.expressProvider.getExpress().get(`${path}/${WEB_VOICE_WORKLET}`, (_req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
      res.setHeader('Cache-Control', 'no-cache')
      res.type('text/javascript').send(WEB_VOICE_WORKLET_SOURCE)
    })
    this.closeRoute = this.webSocketRoutes.add(path, { maxPayload: MAX_MESSAGE }, (ws, req) => {
      this.handleCall(ws, req, callback).catch((error) => {
        this.logger.error('web call failed', error)
        close(ws, INTERNAL_ERROR, 'failed')
      })
    })
  }

  private async handleCall(
    ws: WebSocket,
    req: IncomingMessage,
    callback: (call: IIncomingVoiceCall) => Promise<void>,
  ): Promise<void> {
    const socket = {
      send: (data: string | Buffer) => ws.send(data),
      close: (reason?: string) => close(ws, NORMAL_CLOSURE, reason),
    }
    const media = new WebVoiceMediaStream(socket, this.config.noiseReduction)
    const silent = setTimeout(() => media.hangup('lost'), SILENT_PAGE_MS)
    let limit: ReturnType<typeof setTimeout> | undefined
    onSocketMessage(ws, (data) => {
      if (typeof data === 'string') return media.handleText(data)
      silent.refresh()
      media.handleAudio(data)
    })
    ws.on('close', () => media.handleClose())
    ws.on('error', (error) => this.logger.warn('web call socket error', { message: error.message }))
    media.onClose(() => {
      clearTimeout(silent)
      clearTimeout(limit)
    })

    let grant: IWebVoiceGrant
    try {
      grant = this.calls.grantOf(linkOf(req), this.config.path)
      const ttlSeconds = Math.ceil((grant.expiresAt - Date.now()) / 1000) + 1
      if (await this.idempotency.alreadyProcessed(`web-voice:${grant.id}`, ttlSeconds)) {
        throw new WebVoiceLinkError('LINK_USED')
      }
    } catch (error) {
      if (!(error instanceof WebVoiceLinkError)) throw error
      this.logger.warn('refused a web call', { path: this.config.path, code: error.code })
      close(ws, WEB_VOICE_REFUSED, error.code)
      return
    }
    const channel = await this.calls.channelOf(grant)
    const instances = await this.calls.instancesOf(grant, channel)
    if (media.isClosed) return

    limit = setTimeout(() => media.hangup('time-limit'), grant.maxSeconds * 1000)
    const ready: IWebVoiceServerMessage = { type: 'ready' }
    ws.send(JSON.stringify(ready))
    await callback({
      connection: {
        callId: grant.id,
        from: grant.caller,
        to: '',
        direction: 'inbound',
        channelName: webVoiceChannelName,
        ...(channel
          ? { channelId: channel.id, metadata: { ...channel.metadata, ...grant.metadata } }
          : { metadata: grant.metadata }),
      },
      media,
      voice: this.config.voice,
      injectInstances: [
        ...(grant.auth ? [[Auth, authOf(grant.auth)] as [any, any]] : []),
        ...instances,
      ],
    })
  }

  connect(): void {
    this.expressProvider.listen()
    this.logger.info('web voice ready', { path: this.config.path })
  }

  /** Take no more calls. Those in progress go on: see `drainVoiceCalls`. */
  disconnect(): void {
    this.closeRoute?.()
  }
}

function linkOf(req: IncomingMessage): string | null {
  const query = (req.url ?? '').split('?')[1] ?? ''
  return new URLSearchParams(query).get(WEB_VOICE_LINK_PARAMETER)
}

function authOf(info: object): Auth<object> {
  const auth = new Auth<object>()
  auth.assign(info as never)
  return auth
}

function close(ws: WebSocket, code: number, reason = ''): void {
  ws.close(code, Buffer.byteLength(reason) > MAX_REASON_BYTES ? '' : reason)
  // One that does not answer to the close would hold the shutdown.
  setTimeout(() => ws.terminate(), CLOSE_TIMEOUT_MS).unref?.()
}
