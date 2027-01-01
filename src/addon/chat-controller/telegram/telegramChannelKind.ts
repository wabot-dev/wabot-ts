import { Api, Bot, GrammyError } from 'grammy'
import type { Message, Update } from 'grammy/types'

import { description } from '@/core/description'
import { CustomError } from '@/core/error'
import { Secret } from '@/core/secrets'
import { isSecret } from '@/core/validation'
import {
  ChannelRejectedError,
  type IActiveChannel,
  type IChannelKind,
  type IInboundMessage,
} from '@/feature/connected-channel'
import {
  type ITelegramBot,
  readTelegramMessage,
  safeTelegramError,
  sendTelegramMessage,
  TELEGRAM_API,
  telegramConnection,
} from './telegramMessage'

/** What a user gives to connect their Telegram bot. */
export class TelegramConnectConfig {
  @isSecret()
  @description('The token that @BotFather gives you for your bot')
  botToken!: Secret
}

export interface ITelegramChannelKindOptions {
  /** Your own Bot API server, instead of Telegram's. */
  apiRoot?: string
}

const TOKEN = /^\d+:[\w-]+$/

/** Telegram, for users to connect their own bots with `@connectable`. */
export function telegramChannel(
  options: ITelegramChannelKindOptions = {},
): IChannelKind<TelegramConnectConfig> {
  const apiRoot = options.apiRoot ?? TELEGRAM_API

  const botOf = ({ botToken }: TelegramConnectConfig): ITelegramBot => ({
    api: new Api(botToken.reveal(), { apiRoot }),
    botToken: botToken.reveal(),
    apiRoot,
  })

  const inbound = (
    { config }: IActiveChannel<TelegramConnectConfig>,
    updateId: number,
    message: Message,
  ): IInboundMessage => {
    const bot = botOf(config)
    const topicId = message.is_topic_message ? message.message_thread_id : undefined
    return {
      id: String(updateId),
      connection: telegramConnection(message),
      message: () => readTelegramMessage(bot, message),
      reply: (reply) =>
        accepted(sendTelegramMessage(bot.api, message.chat.id.toString(), reply, topicId)),
    }
  }

  return {
    kind: 'telegram',
    title: 'Telegram',
    config: TelegramConnectConfig,

    async verify(config) {
      if (!TOKEN.test(config.botToken.reveal())) {
        throw new ChannelRejectedError(
          'That is not the token of a Telegram bot: it looks like 123456:ABC-DEF',
        )
      }
      const me = await accepted(botOf(config).api.getMe())
      return { externalId: String(me.id), label: `@${me.username}` }
    },

    async activate({ config, webhook }) {
      await accepted(
        botOf(config).api.setWebhook(webhook.url, {
          secret_token: webhook.secret.reveal(),
          allowed_updates: ['message'],
        }),
      )
    },

    async deactivate({ config, webhook }) {
      const { api } = botOf(config)
      // The bot may be somewhere else by now: leave that alone.
      const { url } = await accepted(api.getWebhookInfo())
      if (url === webhook.url) await accepted(api.deleteWebhook())
    },

    receive(channel, request) {
      const secret = request.header('x-telegram-bot-api-secret-token')
      if (!secret || !channel.webhook.secret.equals(secret)) {
        throw new CustomError({ httpCode: 401, message: 'Invalid secret token' })
      }
      const { update_id, message } = request.json<Update>()
      return message ? [inbound(channel, update_id, message)] : []
    },

    poll(channel, receive) {
      const bot = new Bot(channel.config.botToken.reveal(), { client: { apiRoot } })
      bot.on('message', (ctx) => receive([inbound(channel, ctx.update.update_id, ctx.message)]))
      return {
        connect: () => accepted(bot.start({ allowed_updates: ['message'] })),
        disconnect: () => bot.stop(),
      }
    },

    async send({ config }, to, message) {
      await accepted(sendTelegramMessage(botOf(config).api, to.id, message))
    },
  }
}

/** Telegram answers 401 to a revoked token, and 404 to one that never was. */
async function accepted<T>(call: Promise<T>): Promise<T> {
  try {
    return await call
  } catch (error) {
    if (error instanceof GrammyError && (error.error_code === 401 || error.error_code === 404)) {
      throw new ChannelRejectedError('Telegram does not accept the token of the bot')
    }
    throw safeTelegramError(error)
  }
}
