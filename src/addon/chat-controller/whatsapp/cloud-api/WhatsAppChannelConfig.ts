import type { ConfigReference } from '@/core/config'

export interface IWhatsappChannelConfig {
  number: string | ConfigReference<string>
  /** Defaults to `WHATSAPP_ACCESS_TOKEN`. */
  accessToken?: string | ConfigReference<string>
  /** Meta's phone number id. Defaults to `WHATSAPP_BUSINESS_NUMBER_ID`. */
  businessNumberId?: string | ConfigReference<string>
  /** The token typed when registering the webhook. Defaults to `WHATSAPP_VERIFY_TOKEN`. */
  verifyToken?: string | ConfigReference<string>
  /** The Meta app's secret. Defaults to `WHATSAPP_APP_SECRET`. */
  appSecret?: string | ConfigReference<string>
  /** Defaults to `/whatsapp/hook`. Numbers of the same Meta app share it. */
  webhookPath?: string
  /** Keeps this number's chats apart from those of other `@whatsApp` channels. */
  channelId?: string
}

export class WhatsappChannelConfig {
  constructor(
    public number: string,
    public accessToken?: string,
    public businessNumberId?: string,
    public verifyToken?: string,
    public appSecret?: string,
    public webhookPath: string = '/whatsapp/hook',
  ) {}
}
