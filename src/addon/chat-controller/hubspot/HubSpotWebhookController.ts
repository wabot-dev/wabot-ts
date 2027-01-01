import { IncomingMessage } from 'node:http'

import { CustomError } from '@/core/error'
import { Logger } from '@/core/logger'
import { handleAfterAnswering, inChatOrder } from '@/feature/chat-controller/chatTurns'
import { publicUrl } from '@/feature/http'
import { onPost } from '@/feature/rest-controller/metadata'

import { readRawBody } from '../webhook/readRawBody'
import {
  IHubSpotConversationMessage,
  IHubSpotConversationNewMessageEvent,
  IHubSpotWebhookEvent,
  IHubSpotWebhookEventBatch,
} from './IHubSpotWebhookEvent'
import { IHubSpotMessagePayload } from './IHubSpotMessagePayload'
import { downloadHubSpotAttachments } from './downloadHubSpotAttachments'
import { readHubSpotMessage } from './readHubSpotMessage'
import { verifyHubSpotSignatureV3 } from './verifyHubSpotSignatureV3'

export type IHubSpotMessageListener = (payload: IHubSpotMessagePayload) => Promise<void>

/** A channel connected to the webhook path. */
export interface IHubSpotWebhookReceiver {
  webhookSecret: string
  accessToken: string
  listener: IHubSpotMessageListener
  channelName: string
}

interface IIncoming {
  event: IHubSpotConversationNewMessageEvent
  message: IHubSpotConversationMessage
}

const SIGNATURE_HEADER = 'x-hubspot-signature-v3'
const TIMESTAMP_HEADER = 'x-hubspot-request-timestamp'

/**
 * One webhook path, shared by every channel connected to it. A delivery goes
 * to the first channel whose secret signed it.
 */
export class HubSpotWebhookController {
  private logger = new Logger('wabot:hubspot-webhook')

  constructor(private receivers: ReadonlySet<IHubSpotWebhookReceiver>) {}

  @onPost({ disableJsonParser: true, disableUrlEncodedParser: true })
  async handleWebhook(req: IncomingMessage): Promise<null> {
    const rawBody = await readRawBody(req)

    if (this.receivers.size === 0) {
      // Disconnected, or shutting down: not a 2xx, so HubSpot sends it again.
      throw new CustomError({ httpCode: 503, message: 'No channel is connected to this webhook' })
    }

    const receiver = this.verifiedReceiver(req, rawBody)

    let batch: IHubSpotWebhookEventBatch
    try {
      batch = JSON.parse(rawBody) as IHubSpotWebhookEventBatch
    } catch (err) {
      this.logger.warn(`failed to parse webhook body: ${(err as Error).message}`)
      throw new CustomError({ httpCode: 400, message: 'invalid JSON body' })
    }

    if (!Array.isArray(batch)) {
      throw new CustomError({ httpCode: 400, message: 'expected event batch array' })
    }

    // Before answering, so HubSpot sends again what could not be read.
    const read = await Promise.all(batch.map((event) => this.readIncoming(event, receiver)))
    const incoming = read.filter((item) => item !== null)

    // Answer before the bot does: HubSpot sends again what takes over 5 s.
    handleAfterAnswering(() => this.handleInOrder(incoming, receiver)).catch((err) => {
      this.logger.error('Failed to handle HubSpot webhook payload', err)
    })

    return null
  }

  private verifiedReceiver(req: IncomingMessage, rawBody: string): IHubSpotWebhookReceiver {
    const signature = headerValue(req, SIGNATURE_HEADER)
    const timestamp = headerValue(req, TIMESTAMP_HEADER)
    if (!signature || !timestamp) {
      this.logger.warn('missing signature or timestamp header')
      throw new CustomError({ httpCode: 401, message: 'missing signature headers' })
    }

    // HubSpot signs the whole URL that it calls, which a proxy may hide.
    const path = req.url ?? '/'
    const urls = [`${publicUrl()}${path}`, `https://${req.headers.host}${path}`]
    const receiver = [...this.receivers].find(({ webhookSecret }) =>
      urls.some((url) =>
        verifyHubSpotSignatureV3({
          secret: webhookSecret,
          method: req.method ?? 'POST',
          url,
          rawBody,
          timestampHeader: timestamp,
          signatureHeader: signature,
        }),
      ),
    )
    if (!receiver) {
      this.logger.warn(
        `invalid signature for ${urls.join(' or ')}: check the secret, and WABOT_PUBLIC_URL if HubSpot calls another address`,
      )
      throw new CustomError({ httpCode: 401, message: 'invalid signature' })
    }
    return receiver
  }

  /** The message that an event tells about, or `null` if it is not for the bot. */
  private async readIncoming(
    event: IHubSpotWebhookEvent,
    receiver: IHubSpotWebhookReceiver,
  ): Promise<IIncoming | null> {
    if (!isNewMessage(event)) {
      // The first message of a new conversation has a newMessage event too.
      if (event.subscriptionType !== 'conversation.creation') {
        this.logger.warn(`unhandled subscription type: ${event.subscriptionType ?? 'unknown'}`)
      }
      return null
    }
    if (event.messageType && event.messageType !== 'MESSAGE') return null

    let message: IHubSpotConversationMessage | null
    try {
      const { objectId, messageId } = event
      message = await readHubSpotMessage(String(objectId), messageId, receiver.accessToken)
      // Maybe it cannot be read yet. If it is still missing later, it was deleted.
      if (!message && !event.attemptNumber) throw new Error('404 not found')
    } catch (err) {
      this.logger.error(`failed to read the HubSpot message '${event.messageId}'`, err)
      throw new CustomError({ httpCode: 502, message: 'could not read the message from HubSpot' })
    }
    // What the bot and the team write has events too.
    if (message?.type !== 'MESSAGE' || message.direction !== 'INCOMING') return null
    return { event, message }
  }

  private async handleInOrder(
    incoming: IIncoming[],
    receiver: IHubSpotWebhookReceiver,
  ): Promise<void> {
    const turns = incoming.map(({ event, message }) =>
      inChatOrder(`${receiver.channelName}:${event.objectId}`, async () => {
        try {
          await receiver.listener(await this.toPayload(event, message, receiver))
        } catch (err) {
          this.logger.error(`failed to handle the HubSpot message '${message.id}'`, err)
        }
      }),
    )
    await Promise.all(turns)
  }

  private async toPayload(
    event: IHubSpotConversationNewMessageEvent,
    message: IHubSpotConversationMessage,
    { accessToken, channelName }: IHubSpotWebhookReceiver,
  ): Promise<IHubSpotMessagePayload> {
    const sender = message.senders?.[0]
    return {
      threadId: String(event.objectId),
      messageId: message.id,
      senderId: sender?.actorId ?? 'unknown',
      senderName: sender?.name,
      channelId: message.channelId,
      channelAccountId: message.channelAccountId,
      text: message.text,
      files: await downloadHubSpotAttachments(message.attachments, {
        accessToken,
        logger: this.logger,
      }),
      metadata: {
        subscriptionType: event.subscriptionType,
        portalId: String(event.portalId ?? ''),
        appId: event.appId != null ? String(event.appId) : '',
        channelName,
      },
    }
  }
}

function isNewMessage(event: IHubSpotWebhookEvent): event is IHubSpotConversationNewMessageEvent {
  return event.subscriptionType === 'conversation.newMessage' && !!event.messageId
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name]
  if (Array.isArray(value)) return value[0]
  return value
}
