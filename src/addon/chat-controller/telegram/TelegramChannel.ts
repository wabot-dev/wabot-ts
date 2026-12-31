import { Bot } from 'grammy'

import { TelegramChannelConfig } from './TelegramChannelConfig'
import { injectable } from '@/core/injection'
import { IChatChannel } from '@/feature/chat-controller'
import { IChatMessage } from '@/feature/chat-bot'
import { ITelegramChannelMessage } from './ITelegramChannelMessage'
import { markdownToTelegramHtml } from './markdownToTelegramHtml'
import { telegramChannelName } from './telegramChannelName'
import { readTelegramMessage, telegramAudio, telegramConnection } from './telegramMessage'

@injectable()
export class TelegramChannel implements IChatChannel {
  static channelName = telegramChannelName

  private bot: Bot

  constructor(private config: TelegramChannelConfig) {
    this.bot = new Bot(this.config.botToken)
  }

  listen(callback: (message: ITelegramChannelMessage) => Promise<void>): void {
    this.bot.on('message', async (ctx) => {
      const { botToken } = this.config
      const message = await readTelegramMessage({ api: ctx.api, botToken }, ctx.message)
      if (!message) return

      await callback({
        channel: telegramChannelName,
        chatConnection: telegramConnection(ctx.message),
        message,
        reply: async (replyMessage: IChatMessage) => {
          if (replyMessage.text) {
            await ctx.reply(markdownToTelegramHtml(replyMessage.text), {
              parse_mode: 'HTML',
            })
          }
          const audio = replyMessage.audios?.[0]
          if (!audio) return
          const { input, asVoice } = telegramAudio(audio)
          if (asVoice) await ctx.replyWithVoice(input)
          else await ctx.replyWithAudio(input)
        },
      })
    })
  }

  // Polls until disconnect(). Rejects when Telegram refuses the token, or when
  // another process is polling with it.
  connect(): Promise<void> {
    return this.bot.start()
  }

  disconnect(): Promise<void> {
    return this.bot.stop()
  }
}
