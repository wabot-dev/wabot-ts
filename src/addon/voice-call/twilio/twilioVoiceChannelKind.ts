import { description } from '@/core/description'
import { CustomError } from '@/core/error'
import { Logger } from '@/core/logger'
import { Secret } from '@/core/secrets'
import { isSecret, matches } from '@/core/validation'
import {
  ChannelRejectedError,
  type IActiveVoiceChannel,
  type IChannelAnswer,
  type IChannelUse,
  type IVoiceChannelKind,
} from '@/feature/connected-channel'
import { openTwilioStream } from './openTwilioStream'
import { ITwilioNumber, TwilioApi, TwilioApiError } from './TwilioApi'
import { isValidTwilioSignature } from './twilioSignature'
import { createStreamTicket, isValidStreamTicket } from './twilioStreamTicket'
import { twilioVoiceChannelName } from './twilioVoiceChannelName'
import { connectStreamTwiml, rejectTwiml, sayTwiml } from './twiml'

/** What a user gives to connect a number of their Twilio account. */
export class TwilioConnectConfig {
  @matches(/^AC[0-9a-fA-F]{32}$/, 'the Account SID: AC and 32 more characters')
  @description('The Account SID of your Twilio account. It starts with AC')
  accountSid!: string

  @isSecret()
  @description('The Auth Token of that account')
  authToken!: Secret

  @matches(/^\+[1-9]\d{6,14}$/, 'a number with its country code, like +573001112233')
  @description('The number that will answer, with its country code: +573001112233')
  number!: string
}

type ActiveTwilio = IActiveVoiceChannel<TwilioConnectConfig>

const logger = new Logger('wabot:twilio-voice-channel')

/**
 * The calls of a Twilio number, for users to connect their own with
 * `@connectable`. The number is pointed to the app by itself, and goes back to
 * what it did when the channel is removed. Every request is checked to be
 * signed by Twilio with the token of that account.
 */
export function twilioVoiceChannel(): IVoiceChannelKind<TwilioConnectConfig> {
  return {
    kind: 'twilio',
    title: 'Twilio',
    config: TwilioConnectConfig,

    async verify(config) {
      const [number] = await accepted(apiOf(config).listNumbers(config.number))
      if (!number) {
        throw new ChannelRejectedError(`${config.number} is not a number of that Twilio account`)
      }
      if (!takesCalls(number)) {
        throw new ChannelRejectedError(`${config.number} does not take calls`)
      }
      return { externalId: number.sid, label: number.phone_number, inUse: useOf(number) }
    },

    choices: {
      field: 'number',
      async list(config) {
        const numbers = await accepted(apiOf(config).listNumbers())
        return numbers.filter(takesCalls).map((number) => ({
          value: number.phone_number,
          label: labelOf(number),
          externalId: number.sid,
          inUse: useOf(number),
        }))
      },
    },

    async activate({ config, externalId, webhook }) {
      const api = apiOf(config)
      const { trunk_sid, voice_application_sid } = await accepted(api.getNumber(externalId))
      let updated = await accepted(
        api.updateNumber(externalId, {
          VoiceUrl: webhook.url,
          VoiceMethod: 'POST',
          ...(voice_application_sid ? { VoiceApplicationSid: '' } : {}),
        }),
      )
      if (trunk_sid) {
        // Last: until then the trunk goes on answering, if something fails.
        await accepted(api.removeFromTrunk(trunk_sid, externalId))
        updated = await accepted(api.getNumber(externalId))
      }
      const other = updated.trunk_sid || updated.voice_application_sid
      if (other || updated.voice_url !== webhook.url) {
        throw new ChannelRejectedError(
          `Twilio still sends the calls of ${config.number} to ${other || updated.voice_url}: ` +
            'remove it from the number in the Twilio console, and try again',
        )
      }
    },

    async deactivate({ config, externalId, webhook }, restore: Record<string, string> = NOTHING) {
      const api = apiOf(config)
      const { voice_url, trunk_sid, voice_application_sid } = await accepted(
        api.getNumber(externalId),
      )
      // Whoever changed it in Twilio meanwhile knows better.
      const ours = !trunk_sid && !voice_application_sid && keyOf(voice_url) === keyOf(webhook.url)
      if (ours) await accepted(api.updateNumber(externalId, restore))
    },

    answer(channel, request) {
      const { config, webhook } = channel
      const call = Object.fromEntries(new URLSearchParams(request.rawBody))
      const signature = request.header('X-Twilio-Signature')
      // Not of Twilio, which signs them all: it says nothing of the channel.
      if (!signature) throw new CustomError({ httpCode: 401, message: 'Twilio did not sign this' })
      if (!isValidTwilioSignature(config.authToken.reveal(), signature, webhook.url, call)) {
        throw new ChannelRejectedError(
          'A call came that is not signed with this Auth Token. If it was changed in Twilio, give the new one',
        )
      }
      const parameters: Record<string, string> = {
        from: call.From ?? '',
        to: call.To ?? '',
        callSid: call.CallSid ?? '',
      }
      parameters.ticket = createStreamTicket(webhook.secret.reveal(), parameters)
      return twiml(connectStreamTwiml({ streamUrl: channel.audioUrl, parameters }))
    },

    decline: (message) => twiml(message ? sayTwiml(message) : rejectTwiml()),

    async connect(channel, socket) {
      const { start, media } = await openTwilioStream(socket, ({ callSid }, reason) => {
        if (reason !== 'failed' || !callSid) return socket.close()
        void sayUnavailable(channel, callSid).finally(() => socket.close())
      })
      const { ticket, ...call } = start.customParameters
      const announced =
        start.callSid === call.callSid &&
        isValidStreamTicket(channel.webhook.secret.reveal(), ticket, call)
      if (!announced) throw new Error('it is not of a call that Twilio announced')
      return {
        media,
        connection: {
          callId: call.callSid,
          from: call.from,
          to: call.to,
          direction: 'inbound',
          channelName: twilioVoiceChannelName,
        },
      }
    },
  }
}

/** How a number that did nothing goes back to doing nothing. */
const NOTHING = { VoiceUrl: '' }

/** The end of the address of a channel, which stays when the app moves to another domain. */
function keyOf(url: string | null | undefined): string | undefined {
  return url?.slice(url.lastIndexOf('/') + 1)
}

function apiOf({ accountSid, authToken }: TwilioConnectConfig): TwilioApi {
  return new TwilioApi(accountSid, authToken)
}

function takesCalls({ capabilities }: ITwilioNumber): boolean {
  return capabilities?.voice === true
}

function labelOf({ phone_number, friendly_name }: ITwilioNumber): string {
  // By default it is the same number, written in another way.
  const digits = friendly_name?.replace(/\D/g, '')
  const named = friendly_name && !(digits && phone_number.endsWith(digits))
  return named ? `${phone_number} (${friendly_name})` : phone_number
}

function useOf(number: ITwilioNumber): IChannelUse | undefined {
  const { voice_url, voice_method, voice_application_sid, trunk_sid } = number
  const by = trunk_sid
    ? `the SIP trunk ${trunk_sid}`
    : voice_application_sid
      ? `the TwiML application ${voice_application_sid}`
      : addressOf(voice_url)
  if (!by) return undefined
  const restore: Record<string, string> = { VoiceUrl: voice_url ?? '' }
  if (voice_method) restore.VoiceMethod = voice_method
  if (trunk_sid) restore.TrunkSid = trunk_sid
  else if (voice_application_sid) restore.VoiceApplicationSid = voice_application_sid
  return { by, restore }
}

/** Without its query nor its password, or `undefined` for the greeting that new numbers have. */
function addressOf(url: string | null | undefined): string | undefined {
  if (!url) return undefined
  if (!URL.canParse(url)) return 'an address that is not valid'
  const { host, origin, pathname } = new URL(url)
  return host === 'demo.twilio.com' ? undefined : `${origin}${pathname}`
}

/** The bot cannot go on with a call: tell the caller, who is still there. Never rejects. */
async function sayUnavailable(channel: ActiveTwilio, callSid: string): Promise<void> {
  if (!channel.unavailable) return
  try {
    await apiOf(channel.config).updateCall(callSid, sayTwiml(channel.unavailable))
  } catch (error) {
    logger.warn(`Could not tell the caller that nobody can answer: ${(error as Error).message}`)
  }
}

function twiml(body: string): IChannelAnswer {
  return { contentType: 'text/xml', body }
}

async function accepted<T>(call: Promise<T>): Promise<T> {
  try {
    return await call
  } catch (error) {
    if (error instanceof TwilioApiError && (error.status === 401 || error.status === 403)) {
      throw new ChannelRejectedError(
        'Twilio does not accept the Account SID and the Auth Token',
        error,
      )
    }
    if (error instanceof TwilioApiError && error.status === 404) {
      throw new ChannelRejectedError('The number is no longer in that Twilio account', error)
    }
    throw error
  }
}
