import { IncomingMessage } from 'node:http'
import { CustomError } from '@/core/error'
import { Logger } from '@/core/logger'
import { handleAfterAnswering } from '@/feature/chat-controller/chatTurns'
import { onPost } from '@/feature/rest-controller/metadata'
import { readRawBody } from '../../webhook/readRawBody'
import type { IKapsoMessageReceivedEvent, IKapsoUnknownEvent } from './IKapsoEvent'
import { IKapsoChatMessage } from './IKapsoChatMessage'
import { isSignedByKapso, kapsoMessagesOf, readKapsoMessage } from './kapsoWebhook'

export type IKapsoChannelMessageListener = (
  message: IKapsoChatMessage,
  from: string,
  /** The same for every delivery of the message. */
  idempotencyKey: string,
) => Promise<void>

/** A channel connected to the webhook path. */
export interface IKapsoWebhookReceiver {
  webhookSecret?: string
  /** The number whose messages it takes; any number when missing. */
  phoneNumberId?: string
  listener: IKapsoChannelMessageListener
}

/**
 * One webhook path, shared by every channel connected to it. An event goes to
 * the channel of the number it was sent to, and only if it carries that
 * channel's signature.
 */
export class KapsoWebhookController {
  private logger = new Logger('wabot:kapso-webhook')

  constructor(private receivers: ReadonlySet<IKapsoWebhookReceiver>) {}

  @onPost({ disableJsonParser: true, disableUrlEncodedParser: true })
  async handleWebhook(req: IncomingMessage) {
    const rawBody = await readRawBody(req)

    if (this.receivers.size === 0) {
      // Disconnected, or shutting down: not a 2xx, so Kapso delivers it again.
      throw new CustomError({ httpCode: 503, message: 'No channel is connected to this webhook' })
    }

    const signature = this.header(req, 'x-webhook-signature')
    const receivers = [...this.receivers].filter(
      ({ webhookSecret }) => !webhookSecret || isSignedByKapso(rawBody, signature, webhookSecret),
    )
    if (receivers.length === 0) {
      this.logger.warn('rejected webhook with invalid signature')
      throw new Error('Invalid webhook signature')
    }

    let event: IKapsoUnknownEvent
    try {
      event = JSON.parse(rawBody) as IKapsoUnknownEvent
    } catch (err) {
      this.logger.error('Failed to parse webhook payload', err)
      throw new Error('Invalid webhook payload')
    }

    const received = kapsoMessagesOf(event, this.header(req, 'x-webhook-event'))
    if (!received) return
    const deliveries = received.map((item) => ({ item, to: this.receiverOf(item, receivers) }))

    // Answer before the bot does: Kapso delivers again what takes over 10 s.
    handleAfterAnswering(() => this.handleInOrder(deliveries)).catch((err) => {
      this.logger.error('Failed to handle Kapso webhook payload', err)
    })
  }

  private async handleInOrder(
    deliveries: { item: IKapsoMessageReceivedEvent; to: IKapsoWebhookReceiver }[],
  ): Promise<void> {
    for (const { item, to } of deliveries) {
      await this.handleMessageReceived(item, to.listener)
    }
  }

  private receiverOf(
    event: IKapsoMessageReceivedEvent,
    receivers: IKapsoWebhookReceiver[],
  ): IKapsoWebhookReceiver {
    const phoneNumberId = event.phone_number_id ?? event.conversation?.phone_number_id
    const receiver =
      receivers.find((item) => item.phoneNumberId === phoneNumberId) ??
      receivers.find((item) => !item.phoneNumberId)
    if (!receiver) {
      this.logger.warn(`no channel is connected for the phone number id '${phoneNumberId}'`)
      throw new CustomError({
        httpCode: 404,
        message: 'No channel is connected for this phone number',
      })
    }
    return receiver
  }

  private async handleMessageReceived(
    event: IKapsoMessageReceivedEvent,
    listener: IKapsoChannelMessageListener,
  ): Promise<void> {
    const read = readKapsoMessage(event)
    if (!read) return

    this.logger.trace(`new message from '${read.from}'`)
    // Not the X-Idempotency-Key header: it names a delivery, and a buffered one
    // brings several messages, which Kapso may deliver again one by one.
    await listener(read.message, read.from, event.message.id)
  }

  private header(req: IncomingMessage, name: string): string | undefined {
    const value = req.headers[name]
    return Array.isArray(value) ? value[0] : value
  }
}
