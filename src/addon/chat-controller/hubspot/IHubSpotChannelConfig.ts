import type { ConfigReference } from '@/core/config'

export interface IHubSpotChannelConfig {
  accessToken: string | ConfigReference<string>
  webhookSecret: string | ConfigReference<string>
  webhookPath?: string
  appId?: string
  senderActorId?: string | ConfigReference<string>
  /** Keeps the chats of this channel apart from those of other `@hubspot` channels. */
  channelId?: string
}
