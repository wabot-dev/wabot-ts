# From 2.x to 3.0

Only what an app on 2.x has to change or may notice. What is new has its own skill: `wabot-connected-channels`, `wabot-user-keys`, `wabot-user-assistants`, `wabot-managed-voice-agents`.

`^2.x` never installs 3.0: ask for it with `npm install @wabot-dev/framework@^3.0.0` (`@beta` while it is one), then run `npx wabot-skills sync`. The data stored by 2.x is read as it is, without migrations.

## Calls: required

**The mindset says the realtime model.** `OPENAI_REALTIME_MODEL` is no longer read and there is no default: without `realtime` in `models()`, `answer()` throws and the call hangs up. OpenAI retires `gpt-realtime`, the default of 2.x, on 2027-01-20.

```typescript
async models(): Promise<IMindsetModels> {
  return { realtime: [{ provider: 'openai', model: 'gpt-realtime-2.1', voice: 'marin' }] }
}
```

- `@twilioVoice` had the voice `alloy` by default. Now, without a `voice` in the model or the channel, the provider chooses: say `voice: 'alloy'` to keep it.
- A call where nobody speaks ends by itself: see `silenceSeconds` in `wabot-voice`.
- `TwilioCalls.initiate()` has no `bot`, which did nothing: the controller decides who answers. `VoiceBotRegistry` is gone.

## Everything else: what may change

| What                                    | In 3.0                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `allow: []`, `allowTools([])`           | No tools. It was all of them.                                                                             |
| A 403 or 404 of a model                 | The next model of the list is tried. The turn used to fail.                                               |
| Files of messages by `publicUrl`        | Refused if the address is private, unless the host is in `WABOT_PRIVATE_FILE_HOSTS` (`wabot-ops`).        |
| Webhooks of Kapso, Wasender, HubSpot    | A body over 4 MB gets a 413.                                                                              |
| `Gt`, `Gte`, `Lt`, `Lte` on JSON fields | Texts that are not numbers, such as `'2027-01-31'`, are compared as text. On Postgres they used to throw. |

## Only if the app builds on the inside of the framework

- The constructors of `WasenderReceiver`, `WasenderWebhookController`, `HubSpotWebhookController` and the Kapso ones changed, and `TelegramChannel.connect()` and `disconnect()` return a promise.
- An own `IAudioSpeechSynthesizer` may get no `voice` in its request, and an own realtime engine has to follow the new `IRealtimeVoiceEngine`.
