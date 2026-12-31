import express, { type Request, type Response } from 'express'
import { container } from '@/core/injection'
import { Logger } from '@/core/logger'
import type { IChannelMessage } from '@/feature/chat-controller'
import { handleAfterAnswering } from '@/feature/chat-controller/chatTurns'
import { ExpressProvider } from '@/feature/express'
import { joinWebhookPath } from '../../webhook/joinWebhookPath'
import type {
  IWhatsAppCloudContact,
  IWhatsAppCloudMessage,
  IWhatsAppCloudWebhookPayload,
} from './IWhatsAppCloudWebhookPayload'
import { verifyMetaSignature } from './verifyMetaSignature'
import { whatsAppChannelName } from './whatsAppChannelName'

export type IWhatsAppMessageListener = (message: Omit<IChannelMessage, 'reply'>) => Promise<void>

export interface IWhatsAppReceiverConfig {
  webhookPath: string
  /** The phone number id whose messages it takes. */
  businessNumberId: string
  /** What Meta must send back when the webhook is registered. */
  verifyToken: string
  /** The Meta app's secret, which signs every delivery. */
  appSecret: string
}

/** Meta delivers up to 3 MB in one request. */
const MAX_BODY = '4mb'

const logger = new Logger('wabot:whatsapp-webhook')

/**
 * Receives the messages of one WhatsApp number through the Cloud API webhook.
 * Meta has one webhook per app, whatever the numbers, so several receivers may
 * share a path: each takes the messages sent to its number, and only from
 * deliveries signed with its app secret.
 */
export class WhatsAppReceiverByCloudApi {
  private listener: IWhatsAppMessageListener | null = null
  private leave: (() => void) | null = null

  constructor(private config: IWhatsAppReceiverConfig) {}

  listenMessage(listener: IWhatsAppMessageListener): void {
    this.listener = listener
  }

  connect(): void {
    if (this.leave) return
    const { webhookPath } = this.config
    this.leave = joinWebhookPath<WhatsAppReceiverByCloudApi>(
      'whatsapp',
      webhookPath,
      this,
      (receivers) => {
        const expressProvider = container.resolve(ExpressProvider)
        const app = expressProvider.getExpress()
        app.get(webhookPath, (req, res) => verifyWebhook(receivers, req, res))
        app.post(webhookPath, express.raw({ type: () => true, limit: MAX_BODY }), (req, res) =>
          receiveWebhook(receivers, req, res),
        )
        expressProvider.listen()
      },
    )
  }

  disconnect(): void {
    this.leave?.()
    this.leave = null
  }

  hasVerifyToken(token: unknown): boolean {
    return token === this.config.verifyToken
  }

  isSigned(rawBody: Buffer, signature: string | undefined): boolean {
    return verifyMetaSignature(rawBody, signature, this.config.appSecret)
  }

  /** Handle what a verified delivery brings for this number, in order. */
  async receive(payload: IWhatsAppCloudWebhookPayload): Promise<void> {
    for (const { field, value } of payload.entry.flatMap((entry) => entry.changes)) {
      if (field !== 'messages' || !value.messages) continue
      if (value.metadata.phone_number_id !== this.config.businessNumberId) continue
      for (const message of value.messages) {
        await this.receiveMessage(message, value.contacts ?? [])
      }
    }
  }

  private async receiveMessage(
    message: IWhatsAppCloudMessage,
    contacts: IWhatsAppCloudContact[],
  ): Promise<void> {
    if (message.type !== 'text') {
      logger.warn(`message type '${message.type}' is not supported yet`)
      return
    }
    const contact = contacts.find((item) => item.wa_id === message.from)

    await this.listener?.({
      chatConnection: {
        id: message.from,
        chatType: 'PRIVATE',
        channelName: whatsAppChannelName,
      },
      // Meta delivers again what it believes lost; the message id tells.
      idempotencyKey: message.id,
      message: {
        senderId: message.from,
        senderName: contact?.profile.name ?? message.from,
        text: message.text.body,
      },
    })
  }
}

/** The request Meta makes when the webhook is registered in the app's dashboard. */
function verifyWebhook(
  receivers: ReadonlySet<WhatsAppReceiverByCloudApi>,
  req: Request,
  res: Response,
): void {
  const challenge = req.query['hub.challenge']
  const token = req.query['hub.verify_token']
  const valid =
    req.query['hub.mode'] === 'subscribe' &&
    typeof challenge === 'string' &&
    [...receivers].some((receiver) => receiver.hasVerifyToken(token))
  if (!valid) {
    logger.warn('rejected webhook verification: the verify token does not match')
    res.sendStatus(403)
    return
  }
  res.status(200).type('text/plain').send(challenge)
}

function receiveWebhook(
  receivers: ReadonlySet<WhatsAppReceiverByCloudApi>,
  req: Request,
  res: Response,
): void {
  if (receivers.size === 0) {
    // Disconnected, or shutting down: not a 200, so Meta delivers it again.
    res.sendStatus(503)
    return
  }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  const signature = req.header('x-hub-signature-256')
  const trusted = [...receivers].filter((receiver) => receiver.isSigned(rawBody, signature))
  if (trusted.length === 0) {
    logger.warn('rejected webhook with invalid signature')
    res.sendStatus(401)
    return
  }

  let payload: IWhatsAppCloudWebhookPayload
  try {
    payload = JSON.parse(rawBody.toString('utf8'))
  } catch {
    res.sendStatus(400)
    return
  }

  // Answer before the bot does: a turn may last longer than Meta waits.
  res.sendStatus(200)
  for (const receiver of trusted) {
    handleAfterAnswering(() => receiver.receive(payload)).catch((err) => {
      logger.error('Failed to handle WhatsApp webhook payload', err)
    })
  }
}
