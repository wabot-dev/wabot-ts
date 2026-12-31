import express from 'express'
import type { WebSocket } from 'ws'
import { isProduction } from '@/core/error/clientError'
import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { ExpressProvider } from '@/feature/express'
import { WebSocketRoutes } from '@/feature/http'
import {
  IIncomingVoiceCall,
  IVoiceCallConnection,
  IVoiceChannel,
  OutboundCallIntents,
} from '@/feature/voice-call'
import { TwilioAccountRegistry } from './TwilioAccountRegistry'
import { TwilioVoiceConfig } from './TwilioVoiceConfig'
import { ITwilioStreamStart, TwilioVoiceMediaStream } from './TwilioVoiceMediaStream'
import { isValidTwilioSignature } from './twilioSignature'
import { createStreamTicket, isValidStreamTicket } from './twilioStreamTicket'
import { connectStreamTwiml } from './twiml'
import { twilioVoiceChannelName } from './twilioVoiceChannelName'

/** Twilio sends some 20 ms of audio in each message. */
const MAX_MEDIA_MESSAGE = 64 * 1024
/** How long a stream may stay without saying which call it is. */
const START_TIMEOUT_MS = 10_000
const CLOSE_TIMEOUT_MS = 1000
/** WebSocket close code: the endpoint does not accept what it got. */
const POLICY_VIOLATION = 1008

/**
 * Twilio Programmable Voice as an IVoiceChannel: a webhook returns
 * `<Connect><Stream>` TwiML and a raw WebSocket media endpoint bridges each
 * call. It only surfaces incoming calls — the voice controller picks the bot.
 */
@injectable()
export class TwilioVoiceChannel implements IVoiceChannel {
  private logger = new Logger('wabot:twilio-voice-channel')
  private closeRoute?: () => void
  private stopped = false

  constructor(
    private config: TwilioVoiceConfig,
    private expressProvider: ExpressProvider,
    private webSocketRoutes: WebSocketRoutes,
    private intents: OutboundCallIntents,
    private accounts: TwilioAccountRegistry,
  ) {}

  listen(callback: (call: IIncomingVoiceCall) => Promise<void>): void {
    if (!this.config.publicBaseUrl) {
      this.logger.warn('twilio voice channel not configured (PUBLIC_BASE_URL missing); skipping')
      return
    }
    if (!this.config.verifySignature && isProduction()) {
      this.logger.warn(
        `Anyone can call the bot at ${this.config.webhookPath} as any number: ` +
          'set verifySignature in @twilioVoice',
      )
    }

    const app = this.expressProvider.getExpress()
    const streamUrl = this.config.mediaStreamUrl()

    // 1. Voice webhook → TwiML that opens the media stream; forward call metadata
    //    and the outbound-intent token (if any) as <Parameter>s.
    app.post(this.config.webhookPath, express.urlencoded({ extended: false }), (req, res) => {
      if (this.stopped) {
        // Shutting down: Twilio goes to the number's fallback URL, if it has one.
        res.sendStatus(503)
        return
      }
      const body = (req.body ?? {}) as Record<string, string>
      const query = req.query as Record<string, string | undefined>

      const parameters: Record<string, string> = {}
      if (body.From) parameters.from = body.From
      if (body.To) parameters.to = body.To
      if (body.CallSid) parameters.callSid = body.CallSid
      if (query.intent) parameters.intent = query.intent

      if (this.config.verifySignature) {
        const authToken = this.tokenThatSigned(req, body)
        if (!authToken) {
          this.logger.warn('rejected webhook with invalid Twilio signature', {
            path: this.config.webhookPath,
            to: body.To,
          })
          res.status(403).type('text/plain').send('Invalid Twilio signature')
          return
        }
        parameters.ticket = createStreamTicket(authToken, parameters)
      }
      res.type('text/xml').send(connectStreamTwiml({ streamUrl, parameters }))
    })

    // 2. Bidirectional media stream (raw WebSocket) on the shared HTTP server.
    this.closeRoute = this.webSocketRoutes.add(
      this.config.mediaPath,
      { maxPayload: MAX_MEDIA_MESSAGE },
      (ws) => this.handleStream(ws, callback),
    )
  }

  private handleStream(ws: WebSocket, callback: (call: IIncomingVoiceCall) => Promise<void>): void {
    const close = (code?: number) => {
      ws.close(code)
      // One that does not answer to the close would hold the shutdown.
      setTimeout(() => ws.terminate(), CLOSE_TIMEOUT_MS).unref?.()
    }
    const media = new TwilioVoiceMediaStream({
      send: (data) => ws.send(data),
      close: () => close(),
    })
    const startTimer = setTimeout(() => close(POLICY_VIOLATION), START_TIMEOUT_MS)
    startTimer.unref?.()

    ws.on('message', (data) => media.handleMessage(data.toString()))
    ws.on('close', () => {
      clearTimeout(startTimer)
      media.handleClose()
    })
    ws.on('error', (err) => this.logger.warn('media socket error', { message: err.message }))

    let started = false
    media.onStart((start) => {
      if (started) return // one stream is one call
      started = true
      clearTimeout(startTimer)
      if (this.config.verifySignature && !this.isOfSignedCall(start)) {
        this.logger.warn('rejected a media stream that is not of a call Twilio announced', {
          path: this.config.mediaPath,
        })
        close(POLICY_VIOLATION)
        return
      }

      // Outbound calls dialed via TwilioCallService carry an intent token that
      // holds the per-call greeting (e.g. the reminder message).
      const intent = start.customParameters.intent
        ? this.intents.take(start.customParameters.intent)
        : undefined
      const connection: IVoiceCallConnection = {
        callId: start.callSid ?? start.streamSid,
        from: start.customParameters.from ?? '',
        to: start.customParameters.to ?? '',
        direction: intent ? 'outbound' : 'inbound',
        channelName: twilioVoiceChannelName,
      }
      // Voice precedence: per-call intent → this channel's configured default.
      const voice = intent?.voice ?? this.config.voice
      void callback({ connection, media, greeting: intent?.greeting, voice }).catch((err) =>
        this.logger.error(
          'voice call handler failed',
          err instanceof Error ? { message: err.message } : { err },
        ),
      )
    })
  }

  /**
   * The token that signed a webhook with `X-Twilio-Signature`, over the exact URL
   * Twilio requested and the POST body: the one of the account that owns our
   * number (`To` when they call us, `From` when we call) or this channel's.
   */
  private tokenThatSigned(req: express.Request, body: Record<string, string>): string | undefined {
    const signature = req.header('X-Twilio-Signature')
    const url = this.config.publicBaseUrl.replace(/\/+$/, '') + req.originalUrl
    return this.tokensFor(body.To, body.From).find((token) =>
      isValidTwilioSignature(token, signature, url, body),
    )
  }

  /** Whether a stream says the same as the webhook of a call that Twilio signed. */
  private isOfSignedCall({ callSid, customParameters }: ITwilioStreamStart): boolean {
    const { ticket, ...call } = customParameters
    if (callSid !== call.callSid) return false
    return this.tokensFor(call.to, call.from).some((token) =>
      isValidStreamTicket(token, ticket, call),
    )
  }

  private tokensFor(...numbers: (string | undefined)[]): string[] {
    const ofAccounts = numbers.map(
      (number) => this.accounts.accountForNumber(number ?? '')?.authToken,
    )
    return [...ofAccounts, this.config.authToken].filter((token): token is string => !!token)
  }

  connect(): void {
    this.expressProvider.listen()
    this.logger.info('twilio voice ready', {
      webhook: this.config.webhookPath,
      media: this.config.mediaPath,
    })
  }

  /** Take no more calls. Those in progress go on: see `drainVoiceCalls`. */
  disconnect(): void {
    this.stopped = true
    this.closeRoute?.()
  }
}
