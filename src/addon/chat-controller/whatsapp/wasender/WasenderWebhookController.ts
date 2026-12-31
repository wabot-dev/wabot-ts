import { CustomError } from '@/core/error'
import { Logger } from '@/core/logger'
import { handleAfterAnswering } from '@/feature/chat-controller/chatTurns'
import { onPost } from '@/feature/rest-controller/metadata'
import { verifyWasenderWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from 'wasenderapi'
import type { IWasenderEvent, IWasenderMessageReceivedData } from './IWasenderEvent'
import { extractNumberFromWasenderMessageKey } from './extractNumberFromWasenderKey'
import { IncomingMessage } from 'node:http'
import { readRawBody } from '../../webhook/readRawBody'
import { IWasenderChatMessage } from './IWasenderChatMessage'

export type IWasenderChannelMessageListener = (
  message: IWasenderChatMessage,
  from: string,
  /** The same for every delivery of the message, within the session that got it. */
  messageKey: string,
) => Promise<void>

/** A channel connected to the webhook path. */
export interface IWasenderWebhookReceiver {
  webhookSecret: string
  listener: IWasenderChannelMessageListener
}

/**
 * One webhook path, shared by every channel connected to it. A delivery does
 * not say which session it comes from, so its secret tells: it goes to the
 * first channel with that secret.
 */
export class WasenderWebhookController {
  private logger = new Logger('wabot:wasender-webhook')

  constructor(private receivers: ReadonlySet<IWasenderWebhookReceiver>) {}

  @onPost({ disableJsonParser: true, disableUrlEncodedParser: true })
  async handleWebhook(req: IncomingMessage) {
    const rawBody = await readRawBody(req)

    if (this.receivers.size === 0) {
      // Disconnected, or shutting down: do not say that the message arrived.
      throw new CustomError({ httpCode: 503, message: 'No channel is connected to this webhook' })
    }

    const header = req.headers[WEBHOOK_SIGNATURE_HEADER]
    const signature = Array.isArray(header) ? header[0] : header
    const receiver = [...this.receivers].find((item) =>
      verifyWasenderWebhookSignature(signature, item.webhookSecret),
    )
    if (!receiver) {
      this.logger.warn('rejected webhook with invalid signature')
      throw new CustomError({ httpCode: 401, message: 'Invalid webhook signature' })
    }

    let event: IWasenderEvent
    try {
      event = JSON.parse(rawBody) as IWasenderEvent
    } catch (err) {
      this.logger.error('Failed to parse webhook payload', err)
      throw new CustomError({ httpCode: 400, message: 'Invalid webhook payload' })
    }
    this.logger.trace(`received event ${event.event}`)

    if (event.event !== 'messages.received') {
      this.logger.warn(`unhandled event type ${event.event}`)
      return
    }
    const { messages } = event.data

    // Answer before the bot does, as Wasender asks for.
    handleAfterAnswering(() =>
      this.handleMessages(Array.isArray(messages) ? messages : [messages], receiver.listener),
    ).catch((err) => {
      this.logger.error('Failed to handle Wasender webhook payload', err)
    })
  }

  private async handleMessages(
    messages: IWasenderMessageReceivedData[],
    listener: IWasenderChannelMessageListener,
  ): Promise<void> {
    for (const message of messages) {
      const rawNumber = extractNumberFromWasenderMessageKey(message.key)
      const from = rawNumber.startsWith('+') ? rawNumber : `+${rawNumber}`

      this.logger.trace(`new message from '${from}'`)

      if (message.message.conversation) {
        await listener(
          {
            text: message.message.conversation,
            senderName: message.pushName,
            senderId: from,
            metadata: {
              whatsAppNumber: from,
            },
          },
          from,
          `${message.key.remoteJid}:${message.key.id}`,
        )
      }
    }
  }
}
