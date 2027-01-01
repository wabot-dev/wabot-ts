import { createHmac, timingSafeEqual } from 'node:crypto'
import { Logger } from '@/core/logger'
import { IKapsoChatMessage } from './IKapsoChatMessage'
import type {
  IKapsoBatchEvent,
  IKapsoMessageReceivedEvent,
  IKapsoUnknownEvent,
} from './IKapsoEvent'

const logger = new Logger('wabot:kapso-webhook')

export const KAPSO_MESSAGE_RECEIVED = 'whatsapp.message.received'

/** Whether `X-Webhook-Signature` is the one of this body: hex HMAC-SHA256 with the webhook's secret. */
export function isSignedByKapso(
  rawBody: string,
  signature: string | undefined,
  webhookSecret: string,
): boolean {
  if (!signature) return false
  const expected = createHmac('sha256', webhookSecret).update(rawBody).digest()
  const hex = signature.startsWith('sha256=') ? signature.slice('sha256='.length) : signature
  const provided = Buffer.from(hex, 'hex')
  return expected.length === provided.length && timingSafeEqual(expected, provided)
}

/** The messages of a delivery, or `null` if it is about something else. */
export function kapsoMessagesOf(
  event: IKapsoUnknownEvent,
  eventHeader: string | undefined,
): IKapsoMessageReceivedEvent[] | null {
  const name = eventHeader ?? event.event ?? event.type
  if (name !== KAPSO_MESSAGE_RECEIVED) {
    logger.trace(`unhandled event type ${name}`)
    return null
  }
  return event.batch
    ? (event as unknown as IKapsoBatchEvent).data
    : [event as unknown as IKapsoMessageReceivedEvent]
}

/** What the person wrote and their number, or `null` if it cannot be handled. */
export function readKapsoMessage(
  event: IKapsoMessageReceivedEvent,
): { message: IKapsoChatMessage; from: string } | null {
  const { message, conversation } = event
  if (message.type !== 'text' || !message.text) {
    logger.warn(`message type '${message.type}' is not supported yet`)
    return null
  }

  const rawNumber = message.from ?? conversation?.phone_number ?? ''
  if (!rawNumber) {
    logger.warn('received message without a sender number')
    return null
  }
  const from = rawNumber.startsWith('+') ? rawNumber : `+${rawNumber}`
  const senderName =
    conversation?.contact_name ?? conversation?.kapso?.contact_name ?? message.username ?? from

  return {
    from,
    message: {
      text: message.text.body,
      senderName,
      senderId: from,
      metadata: { whatsAppNumber: from },
    },
  }
}
