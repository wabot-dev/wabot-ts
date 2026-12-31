import type { ConfigReference } from '@/core/config'

export interface ITelegramChannelConfig {
  botToken: string | ConfigReference<string>
  /** Keeps the chats of this channel apart from those of other `@telegram` channels. */
  channelId?: string
}

export class TelegramChannelConfig {
  constructor(public botToken: string) {}
}
