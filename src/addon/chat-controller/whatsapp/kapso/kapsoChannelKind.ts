import { type ConfigReference, resolveConfigReferences } from '@/core/config'
import { description } from '@/core/description'
import { CustomError } from '@/core/error'
import { Secret } from '@/core/secrets'
import { isSecret, matches } from '@/core/validation'
import {
  ChannelRejectedError,
  type IActiveChannel,
  type IChannelKind,
} from '@/feature/connected-channel'
import { KapsoApi, KapsoApiError } from './KapsoApi'
import { kapsoChannelName } from './KapsoChannelName'
import { KapsoSender } from './KapsoSender'
import {
  isSignedByKapso,
  KAPSO_MESSAGE_RECEIVED,
  kapsoMessagesOf,
  readKapsoMessage,
} from './kapsoWebhook'

/** What a user gives to connect a WhatsApp number that is in Kapso. */
export class KapsoConnectConfig {
  @isSecret()
  @description('The API key of your Kapso project')
  apiKey!: Secret

  @matches(/^\d+$/)
  @description('The phone number ID that Kapso shows for the number (only digits)')
  phoneNumberId!: string
}

export interface IKapsoChannelKindOptions {
  /**
   * The key of the app's own Kapso project, when the users' numbers are in it.
   * Users are no longer asked for it. The number's id proves nothing then: check
   * that the number is theirs before connecting it.
   */
  apiKey?: string | ConfigReference<string>
}

/** WhatsApp through Kapso, for users to connect their own numbers with `@connectable`. */
export function kapsoChannel(
  options: IKapsoChannelKindOptions = {},
): IChannelKind<KapsoConnectConfig> {
  const { apiKey } = resolveConfigReferences(options)
  const apiOf = ({ apiKey, phoneNumberId }: KapsoConnectConfig) =>
    new KapsoApi(apiKey.reveal(), phoneNumberId)

  return {
    kind: 'kapso',
    title: 'WhatsApp (Kapso)',
    config: KapsoConnectConfig,
    fixed: apiKey === undefined ? {} : { apiKey },

    async verify(config) {
      const number = await accepted(apiOf(config).getPhoneNumber())
      return {
        externalId: config.phoneNumberId,
        label: number.display_phone_number ?? number.name ?? config.phoneNumberId,
      }
    },

    async activate(channel) {
      await accepted(
        apiOf(channel.config).saveWebhook(markOf(channel), {
          url: channel.webhook.url,
          secret_key: channel.webhook.secret.reveal(),
          events: [KAPSO_MESSAGE_RECEIVED],
        }),
      )
    },

    async deactivate(channel) {
      await accepted(apiOf(channel.config).deleteWebhooks(markOf(channel)))
    },

    receive({ webhook }, request) {
      const signature = request.header('x-webhook-signature')
      if (!isSignedByKapso(request.rawBody, signature, webhook.secret.reveal())) {
        throw new CustomError({ httpCode: 401, message: 'Invalid webhook signature' })
      }
      const events = kapsoMessagesOf(request.json(), request.header('x-webhook-event')) ?? []
      return events.flatMap((event) => {
        const read = readKapsoMessage(event)
        if (!read) return []
        return {
          id: event.message.id,
          connection: { id: read.from, chatType: 'PRIVATE', channelName: kapsoChannelName },
          message: read.message,
        }
      })
    },

    async send({ config }, to, message) {
      const sender = new KapsoSender(config.apiKey.reveal(), config.phoneNumberId)
      await accepted(sender.sendMessage({ from: config.phoneNumberId, to: to.id, message }))
    },
  }
}

/** The channel's key, which only its webhook's URL has, also after the app moves. */
function markOf({ webhook }: IActiveChannel<KapsoConnectConfig>): string {
  return webhook.url.slice(webhook.url.lastIndexOf('/') + 1)
}

async function accepted<T>(call: Promise<T>): Promise<T> {
  try {
    return await call
  } catch (error) {
    if (error instanceof KapsoApiError && (error.status === 401 || error.status === 403)) {
      throw new ChannelRejectedError('Kapso does not accept the API key', error)
    }
    if (error instanceof KapsoApiError && error.status === 404) {
      throw new ChannelRejectedError('That number is not in the Kapso project', error)
    }
    throw error
  }
}
