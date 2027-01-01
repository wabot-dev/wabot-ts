import express from 'express'
import { WebSocketServer } from 'ws'
import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { ExpressProvider } from '@/feature/express'
import { HttpServerProvider } from '@/feature/http'
import {
  IIncomingVoiceCall,
  IVoiceCallConnection,
  IVoiceChannel,
  OutboundCallIntents,
} from '@/feature/voice-call'
import { onSocketMessage } from '@/feature/voice-call/onSocketMessage'
import { TwilioAccountRegistry } from './TwilioAccountRegistry'
import { TwilioVoiceConfig } from './TwilioVoiceConfig'
import { ITwilioStreamStart, TwilioVoiceMediaStream } from './TwilioVoiceMediaStream'
import { isValidTwilioSignature } from './twilioSignature'
import { createStreamTicket, isValidStreamTicket } from './twilioStreamTicket'
import { connectStreamTwiml } from './twiml'
import { twilioVoiceChannelName } from './twilioVoiceChannelName'

/** Twilio sends some 20 ms of audio in each message. */
const MAX_MEDIA_MESSAGE = 64 * 1024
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
  private wss?: WebSocketServer

  constructor(
    private config: TwilioVoiceConfig,
    private expressProvider: ExpressProvider,
    private httpServerProvider: HttpServerProvider,
    private intents: OutboundCallIntents,
    private accounts: TwilioAccountRegistry,
  ) {}

  listen(callback: (call: IIncomingVoiceCall) => Promise<void>): void {
    if (!this.config.publicBaseUrl) {
      this.logger.warn('twilio voice channel not configured (PUBLIC_BASE_URL missing); skipping')
      return
    }

    const app = this.expressProvider.getExpress()
    const httpServer = this.httpServerProvider.getHttpServer()
    const streamUrl = this.config.mediaStreamUrl()

    // 1. Voice webhook → TwiML that opens the media stream; forward call metadata
    //    and the outbound-intent token (if any) as <Parameter>s.
    app.post(this.config.webhookPath, express.urlencoded({ extended: false }), (req, res) => {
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
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MEDIA_MESSAGE })
    this.wss = wss
    httpServer.on('upgrade', (req, socket, head) => {
      // Not `new URL()`: it throws on a target like `//`, and nothing catches it here.
      const pathname = (req.url ?? '').split('?')[0]
      if (pathname !== this.config.mediaPath) return // let other handlers deal with it
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
    })

    wss.on('connection', (ws) => {
      const media = new TwilioVoiceMediaStream({
        send: (data) => ws.send(data),
        close: () => ws.close(),
      })
      onSocketMessage(ws, (data) => media.handleMessage(data))
      ws.on('close', () => media.handleClose())
      ws.on('error', (err) => this.logger.warn('media socket error', { message: err.message }))

      media.onStart((start) => {
        if (this.config.verifySignature && !this.isOfSignedCall(start)) {
          this.logger.warn('rejected a media stream that is not of a call Twilio announced', {
            path: this.config.mediaPath,
          })
          ws.close(POLICY_VIOLATION)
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

  disconnect(): void {
    this.wss?.close()
  }
}
