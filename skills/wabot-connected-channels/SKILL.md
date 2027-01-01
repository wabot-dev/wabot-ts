---
name: wabot-connected-channels
description: Use when the users of a Wabot app connect their own channels at run time — their Telegram bot, their WhatsApp number, their Twilio phone number — instead of the channels being fixed in the code with @telegram / @kapso / @twilioVoice. Covers @connectable, telegramChannel(), kapsoChannel() and twilioVoiceChannel() (calls: choosing a number, unavailable, maxSeconds, replaceCurrent, behaviorId, trying the bot from a panel with @webVoice and channelId), the ConnectedChannels service (options, choices, connect, configure, pause, resume, remove, send), ConnectedChannelRepository and metadata, CurrentChannel in a mindset or tool, writing your own IChannelKind or IVoiceChannelKind, createConnectedChannelsHarness, and what production needs (WABOT_PUBLIC_URL, WABOT_SECRETS_KEY).
---

# Channels that users connect

`@telegram({ botToken })` fixes a channel in the code. Use `@connectable` when **the people who use the app** bring the channel: each customer their own bot or number, without a deploy.

You declare which kinds can be connected and which method their messages go to; the user picks one and gives the credentials. What you do not declare cannot be connected. The framework checks the credentials with the provider, stores them sealed, receives, deduplicates, answers, and keeps the status. The page and who may use it are the app's.

## 1. Declare what can be connected

```typescript
import {
  chatBot,
  ChatBot,
  chatController,
  connectable,
  type IReceivedMessage,
  kapsoChannel,
} from '@wabot-dev/framework'
import { telegramChannel } from '@wabot-dev/framework/telegram' // npm install grammy

@chatController()
export class SupportController {
  constructor(@chatBot(AssistantMindset) private bot: ChatBot) {}

  @connectable({ name: 'support', channels: [telegramChannel(), kapsoChannel()] })
  async onMessage(ctx: IReceivedMessage) {
    await this.bot.sendMessage(ctx.message, async (reply) => {
      await ctx.reply(reply)
    })
  }
}
```

- `name` is stored with every channel: **do not change it**, nor remove a kind, while there are channels connected. They stay stored but stop receiving, and the startup warns how many.
- The method can also have fixed channels (`@cmd()`, `@telegram(...)`).

| Kind                       | Import from | The user gives               | Notes                                                                                 |
| -------------------------- | ----------- | ---------------------------- | ------------------------------------------------------------------------------------- |
| `telegramChannel()`        | `/telegram` | `botToken` (from @BotFather) | `kind: 'telegram'`. Sets the bot's webhook by itself                                  |
| `kapsoChannel()`           | root        | `apiKey`, `phoneNumberId`    | `kind: 'kapso'`, WhatsApp. Creates the webhook in Kapso by itself. Text messages only |
| `kapsoChannel({ apiKey })` | root        | `phoneNumberId`              | The numbers are in the app's own Kapso project. See the warning below                 |

For phone calls there is `twilioVoiceChannel()`: see [Phone numbers](#phone-numbers).

What the app fixes (`apiKey` above; it takes a config reference such as ``str`kapso.api_key` ``) is not asked for, and is refused if the user sends it. **With a shared `apiKey` the number's id proves nothing**: check that the number belongs to that customer before calling `connect`, or one customer could take another's.

## 2. Offer it

`ConnectedChannels` knows nothing about users. **Check who asks and whose channel it is**, with `metadata`:

```typescript
import {
  Auth,
  ConnectedChannel,
  ConnectedChannelRepository,
  ConnectedChannels,
  CustomError,
  isNotEmpty,
  isPresent,
  isRecord,
  isString,
  jwtGuard,
  onDelete,
  onGet,
  onPost,
  restController,
} from '@wabot-dev/framework'

export class ConnectChannelRequest {
  @isString() @isNotEmpty() kind!: string
  @isString() @isNotEmpty() name!: string
  @isRecord('string', 'string') config!: Record<string, string> // `connect` validates it
}

export class ChannelRequest {
  @isString() @isPresent() id!: string
}

@restController('/api/channels')
@jwtGuard()
export class ChannelsController {
  constructor(
    private channels: ConnectedChannels,
    private repository: ConnectedChannelRepository,
    private auth: Auth<{ teamId: string }>,
  ) {}

  @onGet('/options')
  async options() {
    return this.channels.options('support') // [{ kind, title, schema }]: paint the form with it
  }

  @onGet()
  async list() {
    const { teamId } = this.auth.require()
    return (await this.repository.findByMetadata({ teamId })).map(toDto)
  }

  @onPost()
  async connect({ kind, name, config }: ConnectChannelRequest) {
    const { teamId } = this.auth.require()
    return toDto(
      await this.channels.connect({ to: 'support', kind, name, config, metadata: { teamId } }),
    )
  }

  @onDelete('/:id')
  async remove({ id }: ChannelRequest) {
    await this.channels.remove((await this.own(id)).id)
  }

  /** The channel, only if it is of the team of who asks. */
  private async own(id: string): Promise<ConnectedChannel> {
    const channel = await this.repository.find(id)
    if (channel?.metadata.teamId !== this.auth.require().teamId) {
      throw new CustomError({ httpCode: 404, message: 'Channel not found' })
    }
    return channel
  }
}

const toDto = ({ id, kind, name, label, status, lastError }: ConnectedChannel) => ({
  id,
  kind,
  name,
  label, // what the provider calls it: '@sales_bot', '+57 300 111 2233'
  status,
  lastError, // for the user to read
})
```

- `schema` is JSON Schema with the `@description` of each field; secrets are `format: 'password'`.
- **Never ask for a token in the chat**, where the LLM and the history would keep it: ask in a page of the app (from an MCP tool, with `elicitUrl`, see `wabot-mcp`).
- `channel.config` has what the user gave **without the secrets**, to fill the form again.

| Method                              | What it does                                                                                                                                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connect(...)`                      | Checks with the provider, stores, starts to receive                                                                                                                                                                                             |
| `configure(id, { botToken })`       | A new token. What is left out stays. It must be the same bot or number                                                                                                                                                                          |
| `pause(id)` / `resume(id)`          | What arrives while it is paused is ignored for good. `resume` also sets the provider up again: after a failure, or when the app moves to a new domain                                                                                           |
| `remove(id)`                        | Undoes the webhook and forgets the credentials. The conversations stay stored, but one connected again starts new ones. If the provider does not answer nothing is removed (`CHANNEL_NOT_REMOVED`): try again, or `remove(id, { force: true })` |
| `send({ ...connection }, { text })` | Writes without a message to answer. `connection` is the chat's, with its `channelId`                                                                                                                                                            |

To rename a channel or change its links: `channel.rename(name)`, `channel.setMetadata({...})` and `repository.update(channel)`. Everything else goes through `ConnectedChannels`.

### Errors

They are `CustomError`s with a message for the user, so a REST controller answers them as they are:

| Code                        | HTTP | When                                                                     |
| --------------------------- | ---- | ------------------------------------------------------------------------ |
| `CHANNEL_CONFIG_INVALID`    | 400  | A field is missing or wrong; `info.properties` says which                |
| `CHANNEL_CONFIG_FIXED`      | 400  | The user sent what the app fixes                                         |
| `CHANNEL_KIND_NOT_OFFERED`  | 400  | That kind is not in the `@connectable`                                   |
| `CHANNEL_REJECTED`          | 422  | The provider does not accept the credentials                             |
| `CHANNEL_NOT_VERIFIED`      | 502  | The provider did not answer                                              |
| `CHANNEL_NOT_REMOVED`       | 502  | The provider did not answer, so the channel stays as it was              |
| `CHANNEL_ALREADY_CONNECTED` | 409  | That bot or number is connected already, by this user **or another**     |
| `CHANNEL_IN_USE`            | 409  | That number already answers something else; `info.inUse` says what       |
| `CHANNEL_ACCOUNT_CHANGED`   | 409  | `configure` got the token of another bot                                 |
| `CHANNEL_PAUSED`            | 409  | `send` by a paused channel                                               |
| `BEHAVIOR_MISSING`          | 400  | The mindset has a `behavior`, and no `behaviorId` was given              |
| `BEHAVIOR_NOT_OFFERED`      | 400  | That behavior does not exist, or is of another mindset                   |
| `CHANNEL_NOT_OPENED`        | 503  | The stored credentials do not open (the key was lost): `configure` again |
| `SECRETS_KEY_MISSING`       | 503  | `WABOT_SECRETS_KEY` is not set                                           |
| `PUBLIC_URL_MISSING`        | 503  | `WABOT_PUBLIC_URL` is not an https address                               |

`connect` can also succeed with `status: 'failing'`: the credentials are right and the channel is stored, but the provider could not be set up. Show `lastError` and a button that calls `resume`.

A channel in use becomes `failing` when the provider refuses its credentials, and `active` again once something is sent well. A `failing` channel still receives. One that could not be set up goes on `failing` although it can send, until `resume` works or something arrives.

The messages of one chat are handled one after the other, in the order they came, so a question does not overtake the photo it is about. With several instances of the app the order is only kept within each one.

## 3. Use the channel in the bot

`CurrentChannel` is the one that brought the message. Inject it in a mindset, a tool or the controller:

```typescript
import {
  CurrentChannel,
  type IMindset,
  type IMindsetDescription,
  mindset,
} from '@wabot-dev/framework'

@mindset({ tools: [OrderTools] })
export class AssistantMindset implements IMindset {
  constructor(
    private current: CurrentChannel,
    private assistants: AssistantRepository, // the app's: what each customer wrote
  ) {}

  async describe(): Promise<IMindsetDescription> {
    const { assistantId } = this.current.require().metadata
    return (await this.assistants.findOrThrow(assistantId)).toDescription()
  }

  async models() {
    return { llm: [{ model: 'claude-sonnet-5-6' }] }
  }
}
```

- `current.channel` is `undefined` for a message of a fixed channel; `current.require()` throws. Handle the first if the method also has `@cmd()`.
- With `@mindset({ cache })`, return the record's id in `cacheKey()`: without it every customer gets the first one's persona (see `wabot-mindset`).
- To let each customer also choose what their assistant can do, see `wabot-user-assistants`.
- A tool that reads the app's data must filter by the channel's `metadata`, never by an id that the LLM passes.
- Someone who writes to two channels has two conversations.

## Phone numbers

`twilioVoiceChannel()` lets users connect a number of **their own Twilio account**, to be answered by a `@voiceBot`. It goes in a `@voiceController` (see `wabot-voice`); calls and messages cannot share a `@connectable`.

```typescript
import {
  connectable,
  type IVoiceCall,
  twilioVoiceChannel,
  VoiceBot,
  voiceBot,
  voiceController,
} from '@wabot-dev/framework'

@voiceController()
export class PhoneController {
  constructor(@voiceBot(ReceptionMindset) private bot: VoiceBot) {}

  @connectable({
    name: 'phone',
    channels: [twilioVoiceChannel()],
    maxSeconds: 600, // hangs up longer calls: whoever connects the number pays for each minute
    unavailable: { text: 'Ahora no podemos atender. Llame más tarde.', language: 'es-MX' },
  })
  async onCall(call: IVoiceCall) {
    await this.bot.answer(call)
  }
}
```

`CurrentChannel` works the same in the mindset and its tools, and `CurrentCall` says who is calling. With the OpenAI key of each customer (`wabot-user-keys`), the app needs no provider account of its own.

The user gives `accountSid`, `authToken` and `number`. Ask for the first two, and offer the numbers that the account has:

```typescript
export class TwilioAccountRequest {
  @isString() accountSid!: string
  @isSecret() authToken!: Secret
}
export class ConnectNumberRequest extends TwilioAccountRequest {
  @isString() @isNotEmpty() name!: string
  @isString() number!: string
  @isBoolean() @isOptional() replaceCurrent?: boolean
}

@restController('/api/phones')
@jwtGuard()
export class PhonesController {
  constructor(
    private channels: ConnectedChannels,
    private auth: Auth<{ teamId: string }>,
  ) {}

  @onPost('/numbers') // [{ value: '+15551112222', label, connected, inUse? }]
  numbers({ accountSid, authToken }: TwilioAccountRequest) {
    return this.channels.choices('phone', 'twilio', { accountSid, authToken })
  }

  @onPost()
  async connect({ name, replaceCurrent, ...config }: ConnectNumberRequest) {
    const { teamId } = this.auth.require()
    return toDto(
      await this.channels.connect({
        to: 'phone',
        kind: 'twilio',
        name,
        config,
        metadata: { teamId },
        replaceCurrent,
      }),
    )
  }
}
```

- **Nobody touches the Twilio console**: `connect` points the number to the app. `options('phone')` says that `number` is the field to `choose`.
- **A number that already answers something is not taken silently.** `inUse` says what (an address, a TwiML application, a SIP trunk), and `connect` is a 409 `CHANNEL_IN_USE`. Ask the user, and repeat with `replaceCurrent: true`. `remove` leaves the number as it was, unless someone changed it in Twilio meanwhile.
- **`unavailable`** is what the caller hears when the channel is paused or failing, or the bot cannot start or breaks during the call. `language` must be one that [Twilio speaks](https://www.twilio.com/docs/voice/twiml/say/text-speech): in Spanish `es-MX`, `es-US` or `es-ES`. Without it, a paused number sounds busy, and on a failure Twilio uses the number's fallback URL.
- **Every call is checked** to be signed by Twilio with that Auth Token; it cannot be turned off. If the token is changed in Twilio, the next call makes the channel `failing` and says so in `lastError`: ask for the new one and call `configure(id, { authToken })`.
- The Auth Token gives full control of the Twilio account. Recommend a [subaccount](https://www.twilio.com/docs/iam/api/subaccounts) with only that number.
- If the credentials no longer work when the channel is removed, the number keeps pointing to the app: the user must change it in Twilio.
- Only for calls that come in: to call out, see `TwilioCalls` in `wabot-voice`.
- In development Twilio needs a public address: open a tunnel and set `WABOT_PUBLIC_URL`.
- To record the calls of the numbers whose user wants it: `answer(call, { record })`, see `wabot-voice`.

### Which behavior answers — `behaviorId`

When the mindset of the `@voiceBot` has a `behavior` (its users change it, and each version must pass tests: see `wabot-managed-voice-agents`), say which one answers this number:

```typescript
await this.channels.connect({
  to: 'phone',
  kind: 'twilio',
  name,
  config,
  behaviorId: agent.id, // check before that it is of the same team
  metadata: { teamId },
})
await this.channels.setBehavior(channel.id, other.id) // another one, from the next call on
```

- Each call takes the version that is published when it starts.
- A number can be connected before there is one. Until then callers hear `unavailable`, and the channel stays `active`.
- `channel.behaviorId` says which one it is. It is only for calls: a channel of messages refuses it.

### Try it from the panel, without calling

Add `@webVoice()` to the method of the `@connectable`, and make the link of the call with the id of the channel:

```typescript
@connectable({ name: 'phone', channels: [twilioVoiceChannel()], maxSeconds: 600 })
@webVoice()
async onCall(call: IVoiceCall) {
  await this.bot.answer(call)
}
```

```typescript
// In PhonesController, with `private calls: WebVoiceCalls` in the constructor
@onPost('/:id/test-calls')
async testCall({ id }: ChannelRequest) {
  const channel = await this.own(id) // of the team of who asks
  const { teamId } = this.auth.require()
  const { url } = await this.calls.create({ caller: teamId, channelId: channel.id })
  return { url }
}
```

The page gives the link to `startVoiceCall`, with the button of `wabot-voice` ("Calls from a web page"). The same bot answers as if someone had called that number: `CurrentChannel` is that channel, with its name, its `metadata` and its keys.

- It works with a **paused** number too: connect it, pause it, try it, and `resume` it when it answers well.
- With a `behavior`, it answers with the published version (409 `BEHAVIOR_NOT_PUBLISHED` if there is none). To talk to a draft, with no real tool, use `behaviors.testCall(id, version)`.
- **The tools run for real**, and the call is charged to the same keys. A tool that should not book or charge in a test checks `CurrentCall`: `connection.channelName === webVoiceChannelName`.
- The page hears more than a phone does. Before publishing a number, call it once.

## What it needs

| Variable            | Why                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WABOT_SECRETS_KEY` | Seals the credentials (`openssl rand -base64 32`). Without it nobody can connect. Losing it means asking every user for them again (see `wabot-ops`)                      |
| `WABOT_PUBLIC_URL`  | The app's https address, where providers deliver: `POST /_channels/:kind/:key`, and for calls a WebSocket on the same path. Leave it out of any login in front of the app |
| `DATABASE_URL`      | Without it the channels are stored in `.wabot/`, for development                                                                                                          |

Several instances of the app need nothing else: each request reads the channel, so a change applies to the next message everywhere.

**In development**, without `WABOT_PUBLIC_URL`, Telegram is polled. Kapso cannot be: open a tunnel and set its https address. **Use a bot of your own to develop**: polling one takes it away from production.

A channel receives at the address it was connected with. If the app starts at another one, it only warns: call `resume(id)` for each channel to move it. A development copy with the production database cannot take the channels by accident.

## Write your own kind

For a provider that the framework does not bring. It only talks to the provider:

```typescript
import {
  ChannelRejectedError,
  CustomError,
  description,
  type IChannelKind,
  isSecret,
  Secret,
} from '@wabot-dev/framework'

export class AcmeConfig {
  @isSecret()
  @description('The API key of your Acme account')
  apiKey!: Secret
}

export function acmeChannel(): IChannelKind<AcmeConfig> {
  return {
    kind: 'acme', // stable: it is stored
    title: 'Acme Chat',
    config: AcmeConfig,

    async verify({ apiKey }) {
      const account = await acme(apiKey, 'GET', '/me')
      return { externalId: account.id, label: account.name }
    },
    async activate({ config, webhook }) {
      const body = { url: webhook.url, secret: webhook.secret.reveal() }
      await acme(config.apiKey, 'PUT', '/webhook', body) // it may run again: do not add another
    },
    async deactivate({ config }) {
      await acme(config.apiKey, 'DELETE', '/webhook')
    },
    receive({ webhook }, request) {
      const secret = request.header('x-acme-secret')
      if (!secret || !webhook.secret.equals(secret)) {
        throw new CustomError({ httpCode: 401, message: 'Invalid secret' })
      }
      const event = request.json<{ id: string; from: string; text: string }>()
      return [
        {
          id: event.id, // the provider's id of the message: a repeated one is skipped
          connection: { id: event.from, chatType: 'PRIVATE', channelName: 'AcmeChannel' },
          message: { text: event.text, senderId: event.from },
        },
      ]
    },
    async send({ config }, to, { text }) {
      await acme(config.apiKey, 'POST', '/messages', { to: to.id, text })
    },
  }
}

async function acme(apiKey: Secret, method: string, path: string, body?: object) {
  const response = await fetch(`https://api.acme.example${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey.reveal()}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  if (response.status === 401) throw new ChannelRejectedError('Acme does not accept the API key')
  if (!response.ok) throw new Error(`Acme answered ${response.status}`)
  return response.json()
}
```

- **`receive` must prove that the provider is calling** (its signature over `request.rawBody`, or `webhook.secret`) before it reads anything: the URL is not a secret.
- The provider waits for `receive`, so what is slow (downloading a file) goes in `message: async () => ...`, which runs after answering. Return `null` there to skip the message.
- Throw `ChannelRejectedError` only when the credentials are not accepted: it makes the channel `failing`, with that message for the user. Anything else is a passing failure.
- Never put the credentials in the text of an error: it is stored and shown.
- `@isSecret()` goes on a field of the class itself, not in a nested model.

### For calls

`IVoiceChannelKind` is the same without `receive`, `send` and `poll`, and with three methods:

- `answer(channel, request)`: the provider announces a call. **Prove that it is the provider**, and answer `{ contentType, body }` telling it to open the audio at `channel.audioUrl`.
- `decline(message?)`: the answer when nobody can take the call.
- `connect(channel, socket)`: the audio. Resolve with `{ connection, media }`, where `media` is an `IVoiceMediaStream` over `socket`. Anyone can open a WebSocket, so reject one that `answer` did not announce. `media.hangup('failed')` means that the bot broke: tell the caller `channel.unavailable`.

`verify` can also say `inUse: { by, restore }`; `restore` is stored sealed, and `deactivate(channel, restore)` gets it. For a list to choose from, `choices: { field, list(config) }`.

## Testing

`createConnectedChannelsHarness` connects and receives without any provider (see `wabot-testing`):

```typescript
import { createConnectedChannelsHarness } from '@wabot-dev/framework/testing'

const harness = createConnectedChannelsHarness({
  controller: SupportController,
  register: [[AssistantRepository, fakeAssistants]],
})
const channel = await harness.channels.connect({
  to: 'support',
  kind: 'telegram',
  name: 'Sales',
  config: { botToken: 'any' },
  metadata: { teamId: 't1', assistantId: 'a1' },
})
harness.adapter.reply('Hi!')
const turn = await harness.receive(channel, 'hello', { from: 'ann' })
// turn.replies[0].text === 'Hi!'

harness.refuse('That token was revoked') // the provider refuses the next request
```
