import express from 'express'
import { isProduction } from '@/core/error/clientError'
import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { ExpressProvider } from '@/feature/express'
import { WebSocketRoutes } from '@/feature/http'
import {
  IIncomingVoiceCall,
  IVoiceCallConnection,
  IVoiceChannel,
  IVoiceSocket,
  OutboundCallIntents,
  VoiceSocket,
} from '@/feature/voice-call'
import { limitCall } from '@/feature/voice-call/limitCall'
import { TwilioAccountRegistry } from './TwilioAccountRegistry'
import { TwilioVoiceConfig } from './TwilioVoiceConfig'
import { ITwilioStreamStart } from './TwilioVoiceMediaStream'
import { MAX_TWILIO_MESSAGE, openTwilioStream } from './openTwilioStream'
import { isValidTwilioSignature } from './twilioSignature'
import { createStreamTicket, isValidStreamTicket } from './twilioStreamTicket'
import { connectStreamTwiml } from './twiml'
import { twilioVoiceChannelName } from './twilioVoiceChannelName'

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
      { maxPayload: MAX_TWILIO_MESSAGE },
      (ws) => {
        const socket = new VoiceSocket(ws)
        this.handleStream(socket, callback).catch((error: Error) => {
          this.logger.warn(`refused a media stream: ${error.message}`, {
            path: this.config.mediaPath,
          })
          socket.close(POLICY_VIOLATION)
        })
      },
    )
  }

  private async handleStream(
    socket: IVoiceSocket,
    callback: (call: IIncomingVoiceCall) => Promise<void>,
  ): Promise<void> {
    const { start, media } = await openTwilioStream(socket)
    if (this.config.verifySignature && !this.isOfSignedCall(start)) {
      throw new Error('it is not of a call that Twilio announced')
    }
    if (this.config.maxSeconds) limitCall(media, this.config.maxSeconds)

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
    await callback({ connection, media, greeting: intent?.greeting, voice })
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
