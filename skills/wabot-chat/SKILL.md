---
name: wabot-chat
description: Use when wiring chat input/output for a Wabot bot — receiving messages from one or more channels (cmd, socket, telegram, whatsapp, wasender, hubspot), injecting a ChatBot bound to a mindset, and replying. Covers @chatController, @chatBot, @cmd / @socket / @telegram / @whatsApp / @wasender / @hubspot, IReceivedMessage, the ChatBot.sendMessage callback, and the @chatAdapter / runChatAdapters provider model.
---

# Chat controllers, channels, and adapters

A chat controller is the entry point for messages from a transport (terminal, socket, Telegram, WhatsApp). It owns a `ChatBot` bound to one mindset and forwards the message into the bot's processing loop.

## Controller shape

```typescript
import {
  chatBot,
  ChatBot,
  chatController,
  cmd,
  socket,
  whatsApp,
  type IReceivedMessage,
} from '@wabot-dev/framework'
import { telegram } from '@wabot-dev/framework/telegram' // needs `npm install grammy`
import { PixelMindset } from './mindset/PixelMindset'

@chatController()
export class PixelChatController {
  constructor(@chatBot(PixelMindset) private pixel: ChatBot) {}

  @cmd()
  @socket({ namespace: 'pixel' })
  @telegram({ botToken: process.env.TELEGRAM_BOT_TOKEN! })
  @whatsApp('+1555…') // credentials from WHATSAPP_* variables
  async onMessage(ctx: IReceivedMessage) {
    await this.pixel.sendMessage(ctx.message, async (reply) => {
      await ctx.reply(reply)
    })
  }
}
```

Channel decorators stack: each one registers the same method on a different transport. The runner instantiates a channel per registration.

## Integrations with their own SDK — subpath import + install

Integrations backed by a third-party SDK are **not** exported from `@wabot-dev/framework`. Each has its own entry point, and its SDK is an optional peer dependency the app installs only if it uses it. That keeps unused SDKs out of `node_modules`, out of the production bundle and out of startup time.

| Integration                                                                   | Import from                       | Install               |
| ----------------------------------------------------------------------------- | --------------------------------- | --------------------- |
| `@telegram`, `TelegramChannel`                                                | `@wabot-dev/framework/telegram`   | `grammy`              |
| `@slack`, `SlackChannel`                                                      | `@wabot-dev/framework/slack`      | `@slack/bolt`         |
| `@hubspot`, `HubSpotChannel`                                                  | `@wabot-dev/framework/hubspot`    | `@hubspot/api-client` |
| `@wasender`, `WasenderChannel`                                                | `@wabot-dev/framework/wasender`   | `wasenderapi`         |
| `OpenaiChatAdapter`, `OpenaiAudioTranscriber`, `OpenaiAudioSpeechSynthesizer` | `@wabot-dev/framework/openai`     | `openai`              |
| `AnthropicChatAdapter`                                                        | `@wabot-dev/framework/anthropic`  | `@anthropic-ai/sdk`   |
| `GoogleChatAdapter`                                                           | `@wabot-dev/framework/google`     | `@google/genai`       |
| `OpenRouterChatAdapter`                                                       | `@wabot-dev/framework/openrouter` | `@openrouter/sdk`     |
| `DeepSeekChatAdapter`                                                         | `@wabot-dev/framework/deepseek`   | `openai`              |
| `XAIChatAdapter`                                                              | `@wabot-dev/framework/xai`        | `openai`              |

Everything else stays in the root entry, with no extra install: `@cmd`, `@socket`, `@whatsApp` (Cloud API), `@kapso`, the voice channels and `WabotChatAdapter`.

Importing a subpath whose SDK is missing fails at startup with Node's `Cannot find package '<sdk>'`.

`@chatController()` takes no arguments today — `IchatControllerConfig` is currently empty. It applies `@injectable()`.

## `ChatBot` injection

`@chatBot(MindsetCtor)` injects a `ChatBot` instance scoped to that mindset. You can have several in one controller (e.g. a "support" bot and a "sales" bot) — each gets a unique injection token under the hood.

`ChatBot.sendMessage(message, callback)`:

- Persists the incoming message as a `humanMessage` chat item.
- Calls the mindset → adapter loop, executing any tool calls.
- Invokes `callback(replyMessage)` once per `botMessage` item produced.

Inside the loop, the bot picks `models.visionLlm` if any image is attached, otherwise `models.llm`. It will only use providers registered through `@chatAdapter` (see below).

## `IReceivedMessage` and `IChatMessage`

```typescript
interface IReceivedMessage {
  message: IChatMessage
  reply: (message: IChatMessage) => Promise<Record<string, string> | void>
}

interface IChatMessage {
  senderId?: string
  senderName?: string
  text?: string
  images?: IChatMessageImage[]
  documents?: IChatMessageDocument[]
  audios?: IChatMessageAudio[]
  object?: object
  metadata?: Record<string, string>
}
```

The `reply` callback comes from the channel — for `@cmd` it writes to stdout of the connected `cmd:channel` client; for `@socket` it emits a Socket.IO event; for `@telegram`/`@whatsApp`/`@wasender` it calls the provider's send API. You always pass an `IChatMessage`, never raw strings.

**Not every channel sends everything**, and what it does not send is lost without an error:

| Channel                            | What `reply` sends             |
| ---------------------------------- | ------------------------------ |
| `@socket`                          | The whole message, as it is    |
| `@hubspot`                         | `text`, `images`, `documents`  |
| `@telegram`                        | `text`, and the first `audios` |
| `@whatsApp`, `@kapso`, `@wasender` | `text`                         |
| `@slack`, `@cmd`                   | `text`                         |

For an image or a document in the others, put a link in `text`.

A file comes as `base64Url` or as a `publicUrl`. The app only downloads it from public addresses, see `WABOT_PRIVATE_FILE_HOSTS` in `wabot-ops`.

## Channels — what each decorator needs

| Decorator                   | Config                                                                                                                                                  | Notes                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@cmd()`                    | none                                                                                                                                                    | Local Unix socket terminal client. Run `npm run cmd` to chat. State stored under `.wabot/cmd-channel/<route>/`.                                                                                            |
| `@socket({ namespace })`    | `namespace: string \| ConfigReference<string>`                                                                                                          | Mounts a Socket.IO namespace. Tag-fn refs (`str\`socket.namespace\``) supported.                                                                                                                           |
| `@telegram({ botToken })`   | `botToken: string \| ConfigReference<string>`                                                                                                           | Long-poll Telegram bot. Raw token or `str\`telegram.bot_token\``.                                                                                                                                          |
| `@whatsApp(numberOrConfig)` | string OR `{ number, accessToken?, businessNumberId?, verifyToken?, appSecret?, webhookPath? }` (each may be a `ConfigReference`, except `webhookPath`) | WhatsApp Cloud API, see below.                                                                                                                                                                             |
| `@kapso(config?)`           | `{ apiKey?, phoneNumberId?, webhookSecret?, webhookPath? }` (each may be a `ConfigReference`, except `webhookPath`)                                     | WhatsApp through Kapso. Missing fields come from `KAPSO_API_KEY`, `KAPSO_PHONE_NUMBER_ID`, `KAPSO_WEBHOOK_SECRET`. Webhook: `/kapso/hook`. Set the secret: without it, any request is accepted as Kapso's. |
| `@wasender(config?)`        | `{ apiKey?, webhookSecret?, phoneNumber?, webhookPath? }` (each may be a `ConfigReference`, except `webhookPath`)                                       | WaSender integration. Webhook: `/wasender/hook`. Missing fields come from `WASENDER_API_KEY`, `WASENDER_WEBHOOK_SECRET`, `WASENDER_PHONE_NUMBER`.                                                          |
| `@hubspot(config)`          | `{ accessToken, webhookSecret, senderActorId?, webhookPath? }` (each may be a `ConfigReference`, except `webhookPath`)                                  | HubSpot conversations inbox, see below.                                                                                                                                                                    |

Channel configs that accept `ConfigReference` resolve env vars automatically — use `str\`wasender.apiKey\``from`@wabot-dev/framework`to point to`WASENDER_APIKEY`.

### WhatsApp Cloud API webhook

In the Meta app's dashboard, register `https://<your app>/whatsapp/hook` (or your `webhookPath`) with your verify token, and subscribe to the `messages` field. What the decorator does not get comes from the environment, and the app does not start without it:

| Field              | Variable                      | What it is                                                         |
| ------------------ | ----------------------------- | ------------------------------------------------------------------ |
| `accessToken`      | `WHATSAPP_ACCESS_TOKEN`       | Sends the replies                                                  |
| `businessNumberId` | `WHATSAPP_BUSINESS_NUMBER_ID` | Meta's phone number id (not the phone number)                      |
| `verifyToken`      | `WHATSAPP_VERIFY_TOKEN`       | A random text you choose; Meta sends it back when you register     |
| `appSecret`        | `WHATSAPP_APP_SECRET`         | The Meta app's secret: messages without its signature are rejected |

Only text messages are handled for now.

### HubSpot webhook

In the HubSpot app, set the webhooks' target URL to `https://<your app>/hubspot/webhook` (or your `webhookPath`) and subscribe to `conversation.newMessage`, which covers the first message of a conversation too. The app needs the `conversations.read` and `conversations.write` scopes, and `files` to reply with files.

- `accessToken` reads each message (HubSpot's event only says that there is one) and sends the replies; `webhookSecret` is the app's client secret; `senderActorId` (or `HUBSPOT_SENDER_ACTOR_ID`) is who the replies come from, like `A-123456`.
- HubSpot signs the URL that it calls. Set `WABOT_PUBLIC_URL` to that address if your proxy does not pass the original `Host` on, or every message is rejected with a 401.

### When the provider hears back

The webhooks of `@kapso`, `@whatsApp`, `@wasender` and `@hubspot` answer the provider before the bot replies, so a long turn does not cause a second delivery. If the provider delivers a message twice anyway, the bot handles it once. A shutdown waits for the messages already accepted.

### Channels that the app's users connect

The decorators above fix a channel in the code. When each customer brings their own bot or number, use `@connectable({ name, channels: [telegramChannel(), kapsoChannel()] })` on the same method: see `wabot-connected-channels`.

### Several channels of the same kind

`@kapso` and `@whatsApp` numbers can share one `webhookPath`: each message goes to the channel of the number it was sent to. `@wasender` and `@hubspot` channels are told apart by their `webhookSecret`: with the same secret, give each one its own `webhookPath`.

**Give each one a `channelId`**, or someone who writes to two of your bots has a single conversation shared by both:

```typescript
@telegram({ botToken: str`telegram.sales_token`, channelId: 'sales' })
async onSales(ctx: IReceivedMessage) { ... }

@telegram({ botToken: str`telegram.support_token`, channelId: 'support' })
async onSupport(ctx: IReceivedMessage) { ... }
```

Every channel decorator with config accepts it. It is part of the chat's identity: **adding or changing it on a live channel starts new conversations** and leaves the previous ones behind. A channel that already has chats keeps them without a `channelId`; put one only on the new channel.

### A channel that cannot connect

A wrong token or a lost connection affects only that channel: the error is logged (`wabot:chat-controller:error`) and it is retried after 5 s, waiting longer each time up to 5 min. The app keeps running, so make that log visible: like every framework log it needs `DEBUG=wabot:*:error` or, in JSON format, `WABOT_LOG_LEVEL=error`. In a custom `IChatChannel` that holds a connection open, return its promise from `connect()` to get the same; what `connect()` throws synchronously still stops the startup.

## Chat resolution

When a message arrives, `ChatResolver` looks up the `Chat` by `IChatConnection` (`{ chatType: 'PRIVATE' | 'GROUP', channelName, id, channelId? }`). If none exists, a new `Chat` is created under a lock. You never write this resolution code — it's already wired.

Deliveries tagged with an `idempotencyKey` (a provider message id — `@whatsApp` and `@kapso` set it) are deduplicated: a repeat within `WABOT_IDEMPOTENCY_TTL_SECONDS` (default 3600) is skipped, so webhook retries don't re-run the turn or double-bill the LLM. Set `idempotencyKey` on the `IChannelMessage` your custom channel emits to opt in (see `Idempotency` in `wabot-ops`).

Inside a chat handler, these tokens are available in the child container:

- `Chat` — the resolved chat entity
- `ChatMemory` — append/read chat items for this chat
- `ChatOperator` — convenience wrapper (see `wabot-mindset`)
- `Auth` — populated if the channel attached auth (e.g. via `injectInstances`)

## Chat adapters (providers)

Each LLM provider has a `@chatAdapter({ provider: 'name' })` class implementing `IChatAdapter.nextItems`. The framework ships adapters for `openai`, `anthropic`, `google`, `openrouter`, `deepseek`, `xai`, and `wabot`. All but `wabot` live in their own subpath and need their SDK installed (see the table above).

The project runner registers adapters automatically based on env keys (`OPENAI_API_KEY` → OpenAI, `ANTHROPIC_API_KEY` → Anthropic, `GOOGLE_API_KEY` → Google, `OPENROUTER_API_KEY` → OpenRouter), loading each adapter lazily — no import needed, only `npm install` of the provider's SDK. A provider in `userKeys` (`wabot-user-keys`) is loaded too, also without a key of the app. A key set without its SDK installed stops startup with an error naming the package to install. To override, pass `chatAdapters: [...]` to `run({ chatAdapters: [MyAdapter, OpenaiChatAdapter] })`.

To call them manually (outside the runner):

```typescript
import { runChatAdapters } from '@wabot-dev/framework'
import { OpenaiChatAdapter } from '@wabot-dev/framework/openai'
runChatAdapters([OpenaiChatAdapter])
```

`runChatAdapters` binds a `UnionChatAdapter` to the `ChatAdapter` token — it dispatches by `IMindsetModelRef.provider`.

To build your own adapter, implement `IChatAdapter`:

```typescript
import {
  chatAdapter,
  IChatAdapter,
  IChatAdapterNextItemsReq,
  IChatAdapterNextItemsRes,
  singleton,
} from '@wabot-dev/framework'

@chatAdapter({ provider: 'my-llm' })
@singleton()
export class MyLlmAdapter implements IChatAdapter {
  async nextItems(req: IChatAdapterNextItemsReq): Promise<IChatAdapterNextItemsRes> {
    // map req.systemPrompt + req.prevItems + req.tools to your API, return { nextItems, usage }
    return {
      nextItems: [],
      usage: { inputTokens: 0, outputTokens: 0, provider: 'my-llm', model: req.models[0].model },
    }
  }
}
```

## Rules

- Keep controllers thin — fetch from `ctx.message`, call `bot.sendMessage`, return. Business logic belongs in modules/services.
- Don't pass raw strings to `ctx.reply` — wrap them in `{ text: '...' }`.
- The reply callback is async; await it so the channel actually flushes.
- `@chatBot(Mindset)` is a parameter decorator — it can only appear in a constructor.
- If you add a new chat adapter, its file must be imported during the runner's scan (so the `@chatAdapter` side-effect runs); place it inside `directories`.
- Avoid building a mindset/controller pair when one controller can route between several mindsets with multiple `@chatBot(...)` constructor params.

## Testing

`createChatControllerHarness({ controller })` from `@wabot-dev/framework/testing` drives a `@chatController` end-to-end without a real channel (same per-message container path as production, `@chatBot` included), with a scripted `MockChatAdapter` playing the LLM. Custom `IChatAdapter` implementations should pass `chatAdapterConformanceCases`. See the `wabot-testing` skill.
