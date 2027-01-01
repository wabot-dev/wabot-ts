---
name: wabot-voice
description: Use when building real-time voice bots for Wabot — phone calls over Twilio (inbound and outbound) and calls from a web page, bridged to an OpenAI Realtime model, with the same Mindset as the brain. Covers @voiceController, @voiceBot, @webVoice + WebVoiceCalls (one-time call links) + startVoiceCall in the browser (@wabot-dev/framework/voice-client), CurrentCall (who is calling), @twilioVoice (webhook/media routes + X-Twilio-Signature verification), VoiceBot.answer, IVoiceCall, the voice of the bot (OpenAI's own, ElevenLabs with ELEVENLABS_API_KEY, or an open source one such as Kokoro or Qwen3-TTS with SpeechServer) and the Voices list to choose from, recording the calls (answer({ record }), CallRecordings to list, play and delete them, RecordingStore for a bucket), TwilioCalls.initiate (channel picked by `from`) + TwilioAccountRegistry (multiple numbers/accounts), InitiateCallTools, the @realtimeVoiceEngine provider model, and how run() auto-boots it. Also the speechToText/textToSpeech chat voice notes.
---

# Voice controllers, channels, and the realtime engine

A voice controller is the entry point for calls from a transport: a phone (Twilio) or a web page. It owns one or more `VoiceBot`s (each bound to a mindset) and, when a call connects, answers with the right one. The live call audio is bridged to a realtime speech model, so the same `Mindset` that powers a chat bot also powers the call.

## Controller shape

```typescript
import {
  str,
  twilioVoice,
  VoiceBot,
  voiceBot,
  voiceController,
  type IVoiceCall,
} from '@wabot-dev/framework'
import { PhoneAssistantMindset } from './PhoneAssistantMindset'

@voiceController()
export class VoiceController {
  constructor(@voiceBot(PhoneAssistantMindset) private assistant: VoiceBot) {}

  // publicBaseUrl resolves PUBLIC_BASE_URL; the signature is checked with TWILIO_AUTH_TOKEN
  @twilioVoice({ publicBaseUrl: str`public.base.url`, verifySignature: true })
  async onCall(call: IVoiceCall) {
    // Route here by the dialed number, hour, etc. `call.greeting` carries the
    // outbound intent's opening line; inbound falls back to your own text.
    await this.assistant.answer(call, {
      greeting: call.greeting ?? 'Saluda breve y cálidamente y pregunta en qué puedes ayudar.',
    })
  }
}
```

Inbound needs **no wiring**: `run()` auto-loads the realtime engine (with `OPENAI_API_KEY`, or with `openaiKey()` in some `userKeys`) and boots every `@voiceController`. `@voiceController()` takes no arguments today and applies `@injectable()`.

## `VoiceBot` injection

`@voiceBot(MindsetCtor)` is a **constructor parameter** decorator injecting a `VoiceBot` scoped to that mindset — the voice analogue of `@chatBot`. Put several in one controller and pick by `call.connection.to` instead of building a controller per mindset.

`VoiceBot.answer(call, options?)`:

- Opens a `RealtimeVoiceSession` bridging `call.media` ⇄ the realtime engine, using the mindset's system prompt, tools and `models().realtime`.
- `options: { greeting?: string; voice?: string; record?: boolean | { keepDays?, metadata? } }` — `greeting` is the instruction for the bot's opening line; without it, `call.greeting`. `voice` is another voice of whoever speaks (see [The voice](#the-voice--voice-in-modelsrealtime)); usually you leave it to the mindset. `record` keeps the audio (see [Recording the calls](#recording-the-calls--callrecordings)).
- Returns the `RealtimeVoiceSession` (usually you just `await` it).

## The model — `models().realtime`

The mindset says which model answers its calls. It is **required**: there is no default, and a call to a mindset without it fails with an error that says so.

```typescript
export class PhoneAssistantMindset implements IMindset {
  async models() {
    return {
      realtime: [
        { provider: 'openai', model: 'gpt-realtime-2.1' },
        { provider: 'openai', model: 'gpt-realtime-2.1-mini' }, // if the first does not open
      ],
    }
  }
}
```

The candidates are tried in order when the call connects: one that OpenAI refuses, or that does not connect in 5 seconds, gives way to the next. A mindset that also answers chats has its `llm` next to `realtime`.

| Model                   | For                                                                    | Audio in / out, per 1M tokens |
| ----------------------- | ---------------------------------------------------------------------- | ----------------------------- |
| `gpt-realtime-2.1`      | The one to start with: the strongest at reasoning and choosing tools   | $32 / $64                     |
| `gpt-realtime-2.1-mini` | A third of the price. Say in the prompt when to use each tool          | $10 / $20                     |
| `gpt-realtime-1.5`      | Does not reason: for simple conversations where the delay matters most | $32 / $64                     |

- Read on 2026-12-31: check the [models](https://developers.openai.com/api/docs/models) and the [retirements](https://developers.openai.com/api/docs/deprecations) of OpenAI before choosing. `gpt-realtime` and `gpt-realtime-mini` stop on 2027-01-20, and `gpt-realtime-2` on 2027-06-01.
- The 2.1 models say short phrases before they use a tool ("let me check"). If they are too many, say in `workflow` when to say them.
- When you change the model, try the prompt again: the 2.1 models follow it more literally, and rules that contradict each other cost more.
- `gpt-live-*` models use another API and do not work here.
- With the key of each customer instead of `OPENAI_API_KEY`: `{ model: 'gpt-realtime-2.1', keyId }`. See `wabot-user-keys`.

## The voice — `voice` in `models().realtime`

Each candidate also says whose voice is heard. Leave it out and OpenAI chooses.

```typescript
async models() {
  return {
    realtime: [
      {
        model: 'gpt-realtime-2.1', // listens, thinks and uses the tools
        voice: { provider: 'elevenlabs', model: 'eleven_flash_v2_5', voice: 'JBFqnCBsd6RMkjVDRZzb' },
      },
      { model: 'gpt-realtime-2.1', voice: 'marin' }, // if ElevenLabs does not answer
    ],
  }
}
```

- **A text** is a voice of the model itself: `'marin'` and `'cedar'` are the ones OpenAI recommends.
- **`{ provider, model, voice, keyId? }`** is a voice of another provider. The realtime model answers in text and that voice says it, sentence by sentence as it is written. Interrupting, tools and `end_call` work the same.
- It wins over the voice of the channel (`@twilioVoice({ voice })`, `@webVoice({ voice })`) and of `initiate({ voice })`, which are used by the candidates without one. `answer(call, { voice })` wins over all, and names a voice of whoever speaks.

Before answering, the other voice is asked for one word that nobody hears. If it fails (no credit, a voice that does not exist, 5 seconds without audio) the next candidate answers, so **end the list with a voice of OpenAI**. If it is lost in the middle of a call, the call is hung up instead of going on in silence.

What to know before you choose one:

- **It answers a little later** than OpenAI's own voice: the first sentence has to be written before it is said. Try it on a real call.
- **It loses the tone of the model**, which writes without hearing itself. Say in the mindset that it speaks on the phone: short sentences, numbers and dates as they are said, no lists or symbols. `*`, `#` and backticks are not read aloud.
- **What the bot says is sent to that provider too.** Say so in your privacy notice.
- **Answering in text is the less travelled mode of the realtime models.** With `gpt-realtime-1.5` there are [reports](https://community.openai.com/t/gpt-realtime-1-5-text-output-mode-broken-when-tools-are-enabled/1375106) of it writing `{}`, or control tokens such as `<|audio_text|>`. The framework removes the tokens; for the rest, test your prompt and tools with the model you will use.

### ElevenLabs

Set `ELEVENLABS_API_KEY`; there is no package to install. With the key of each customer, `keyId` inside `voice` and `elevenLabsKey()` in `userKeys` (`wabot-user-keys`).

Use `eleven_flash_v2_5`, the fast one of the models that work here; `eleven_v4_turbo` only works with another API of ElevenLabs. Each plan generates [a limited number of sentences at once](https://elevenlabs.io/docs/overview/models#concurrency-and-priority): look at yours before you take many calls.

### Open source voices — `SpeechServer`

They run on a server with the speech API of OpenAI (`/v1/audio/speech`), on your machine or rented. Declare it once, in any file that `run()` scans, and use its `provider`:

```typescript
import { audioSpeechSynthesizer, Env, singleton, SpeechServer } from '@wabot-dev/framework'

@audioSpeechSynthesizer({ provider: 'kokoro' })
@singleton()
export class KokoroVoices extends SpeechServer {
  constructor(env: Env) {
    super({ url: env.requireString('KOKORO_URL') }) // http://localhost:8880/v1
  }
}
```

`voice: { provider: 'kokoro', model: 'kokoro', voice: 'ef_dora' }`. `apiKey` is optional, for a server that asks for one.

| Model                                                           | License    | Spanish                                                                 | Needs                                                                               |
| --------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M)         | Apache-2.0 | 3 voices: `ef_dora`, `em_alex`, `em_santa`                              | Little: [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI) also runs on CPU |
| [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) (0.6B or 1.7B) | Apache-2.0 | Yes, with 9 voices, none native in Spanish; the `Base` ones clone yours | A GPU, with [vLLM-Omni](https://docs.vllm.ai/projects/vllm-omni/)                   |

- It must give PCM at 24 kHz with one channel, as those two do. For the phone it is converted to 8 kHz.
- The server has to be near and awake: one that takes seconds to load the model makes the first call fall to the next candidate.
- Clone a voice only with the written permission of its owner.

### Let a person choose — `Voices`

```typescript
constructor(private voices: Voices) {}

// [{ voice, name, description?, languages?, previewUrl? }]
await this.voices.list({ provider: 'elevenlabs', keyId }) // of the account of that key
await this.voices.list({ provider: 'kokoro' })
```

Check that what they send back is in the list, store it, and return it from `models()`. OpenAI has no such list: offer the ones you choose.

Any other provider: a class with `@audioSpeechSynthesizer({ provider })` that implements `IAudioSpeechSynthesizer`, with `stream()` for calls.

## `IVoiceCall`

```typescript
interface IVoiceCall {
  connection: IVoiceCallConnection
  media: IVoiceMediaStream
  greeting?: string // opening line from an outbound initiate() intent
  voice?: string //    from initiate({ voice }) or @twilioVoice({ voice }), if the mindset says none
}

interface IVoiceCallConnection {
  callId: string //  provider call id (Twilio CallSid)
  from: string //     caller, E.164 (+57…)
  to: string //       callee (the number dialed), E.164
  direction: 'inbound' | 'outbound'
  channelName: string
  metadata?: Record<string, string> // what the app put in the link of a web call, and in the connected channel
  channelId?: string // the number that a user connected, with @connectable
}
```

`connection.to` is the number the caller dialed — route multiple numbers to different bots with it. You never touch `media` directly; `VoiceBot.answer` owns it.

### Who is calling, in the mindset and its tools — `CurrentCall`

```typescript
@mindset({ tools: [AppointmentTools] })
export class PhoneAssistantMindset implements IMindset {
  constructor(private call: CurrentCall) {}

  async describe() {
    const from = this.call.connection?.from // undefined when this mindset answers a chat
    // …
  }
}
```

`call.connection` is the `IVoiceCallConnection` above; `call.require()` throws outside a call. On the phone, `from` is only as good as the caller ID: do not give private data because of it.

## Inbound — the `@twilioVoice` channel

For **one account, the app's**. If each customer connects a number of their own Twilio account from a page of the app, use `@connectable({ channels: [twilioVoiceChannel()] })`: see "Phone numbers" in `wabot-connected-channels`.

```typescript
@twilioVoice({
  publicBaseUrl: str`public.base.url`,          // origin Twilio reaches you on (ngrok/domain)
  webhookPath: '/voice/sales/incoming',         // per-channel route (give each a distinct path)
  mediaPath: '/voice/sales/media',              // per-channel media route (distinct too)
  verifySignature: bool`twilio.verify.signature:true`, // set it to false only in local dev
  authToken: str`twilio.auth.token`,            // token for signature checks (else TWILIO_AUTH_TOKEN)
  numbers: ['+15551112222'],                    // numbers Twilio routes here (see Outbound)
})
```

| Option                      | Type                                    | Notes                                                                                                                                                                                                            |
| --------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publicBaseUrl`             | `string \| ConfigReference<string>`     | Builds the webhook + `wss://` media URL.                                                                                                                                                                         |
| `webhookPath` / `mediaPath` | `string \| ConfigReference<string>`     | Default `/voice/twilio/incoming` and `/voice/twilio/media`. Give each channel distinct paths if you register more than one.                                                                                      |
| `voice`                     | `string \| ConfigReference<string>`     | The voice for the models of the mindset that do not say one. Without it, the provider chooses.                                                                                                                   |
| `maxSeconds`                | `number \| ConfigReference<number>`     | The app hangs up after it. **By default there is no limit**, and the model charges by the minute: set one (`maxSeconds: 600`).                                                                                   |
| `verifySignature`           | `boolean \| ConfigReference<boolean>`   | Validate `X-Twilio-Signature` (invalid/missing → 403) and accept only audio streams of calls Twilio announced. Off by default: **turn it on in production**, or anyone can talk to the bot as any caller number. |
| `authToken`                 | `string \| ConfigReference<string>`     | Token used to verify; multi-account routes also try the token of the account owning your number: `To` inbound, `From` outbound (see below).                                                                      |
| `numbers`                   | `string[] \| ConfigReference<string[]>` | Caller-ID numbers Twilio routes to this webhook. Lets **outbound** calls pick this channel by `from` — only needed to disambiguate when you declare several channels.                                            |

Config values may be literals or **core config references** (`str`/`bool`/`strArr` from `@wabot-dev/framework`, resolved from env like the chat decorators — `twilio.verify.signature` → `TWILIO_VERIFY_SIGNATURE`, `:` gives the default). Point each Twilio number's Voice webhook (HTTP POST) at the channel's `webhookPath`. One route serves any number of numbers/accounts — Twilio always sends `To`.

## Calls from a web page — `@webVoice`

The person talks to the bot from the browser. The audio goes through your app, so the prompt, the tools and the API key never reach the page. It takes three pieces.

**1. The controller**, the same as for the phone. One controller can have both:

```typescript
@voiceController()
export class VoiceController {
  constructor(@voiceBot(PhoneAssistantMindset) private assistant: VoiceBot) {}

  @webVoice() // { path?: '/voice/web', voice?, noiseReduction?: 'far_field' }
  async onWebCall(call: IVoiceCall) {
    await this.assistant.answer(call, { greeting: 'Saluda y pregunta en qué puedes ayudar.' })
  }
}
```

**2. Who may call.** Nobody gets to the bot without a link, and your app gives them. Make them in an endpoint that checks the user:

```typescript
@restController('/api/voice-calls')
export class VoiceCallsController {
  constructor(
    private calls: WebVoiceCalls,
    private auth: Auth<IUserAuth>,
    private rateLimiter: RateLimiter,
  ) {}

  @onPost()
  @jwtGuard()
  async create() {
    const { userId } = this.auth.require()
    const { allowed } = await this.rateLimiter.hit(`voice:${userId}`, {
      limit: 10,
      windowSeconds: 3600,
    })
    if (!allowed) throw new CustomError({ httpCode: 429, message: 'Too many calls' })
    const { url } = await this.calls.create({ caller: userId, auth: { userId }, maxSeconds: 300 })
    return { url }
  }
}
```

| `create` option | Notes                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `caller`        | Who calls: `connection.from`.                                                                                                                  |
| `auth`          | What `Auth` gives the tools in this call, so tools written for a chat or an endpoint work the same. Without it, nobody.                        |
| `metadata`      | Strings for the controller, the mindset or the tools: `connection.metadata`.                                                                   |
| `channelId`     | Answer as a number that a user connected, to try its bot from a panel. See `wabot-connected-channels`.                                         |
| `maxSeconds`    | The app hangs up after it. Default 600, or the one of the `@connectable`. The model charges by the minute: keep it as short as the use allows. |
| `ttlSeconds`    | How long the link waits to be used. Default 60.                                                                                                |
| `path`          | Which `@webVoice` answers, if there are several.                                                                                               |

The link works **once**, is sealed with `WABOT_SECRETS_KEY` (required: `openssl rand -base64 32`; the page cannot read or change it) and points to `WABOT_PUBLIC_URL` (default `http://localhost:<PORT>`). For a public page without login, still limit the links by visitor: each one is minutes you pay.

**3. The page.** `startVoiceCall` does the microphone, the playback, the interruptions and hanging up; the buttons are yours. It works in an island and in any other frontend (React, Vue, plain JavaScript):

```tsx
// CallButton.island.tsx
import { island, useEffect, useRef, useState } from '@wabot-dev/framework/ui'
import {
  startVoiceCall,
  VoiceCallError,
  type VoiceCallState,
} from '@wabot-dev/framework/voice-client'

async function newLink() {
  const response = await fetch('/api/voice-calls', { method: 'POST' })
  if (!response.ok) throw new Error('No se pudo iniciar la llamada')
  return (await response.json()).url
}

function CallButton() {
  const [state, setState] = useState<VoiceCallState>('ended')
  const [problem, setProblem] = useState('')
  const going = useRef<AbortController | null>(null)
  useEffect(() => () => going.current?.abort(), []) // the component goes away: hang up

  async function call() {
    setProblem('')
    going.current = new AbortController()
    try {
      const call = await startVoiceCall(newLink, {
        onState: setState,
        signal: going.current.signal,
      })
      const reason = await call.ended
      if (reason === 'lost' || reason === 'failed') setProblem('Se cortó la llamada')
    } catch (error) {
      const code = error instanceof VoiceCallError ? error.code : ''
      if (code === 'MICROPHONE_DENIED') setProblem('Permite el micrófono para llamar')
      else if (code !== 'CANCELLED') setProblem('No se pudo iniciar la llamada')
    }
  }

  return state === 'ended' ? (
    <button onClick={call}>Llamar {problem}</button>
  ) : (
    <button onClick={() => going.current?.abort()}>Colgar ({state})</button>
  )
}

export default island(CallButton)
```

- Pass a **function** that asks for the link, not a link: it runs after the person allowed the microphone, so the link does not expire while they decide.
- Call it **from a click**: browsers play no sound before one (`NEEDS_CLICK`). Browsers give the microphone only to **https** pages and `localhost` (`NOT_SUPPORTED`).
- States: `connecting`, `listening` (the person's turn), `speaking` (the bot is heard), `ended`.
- The call: `call.muted = true`, `call.hangUp()`, `await call.ended` → `hung-up`, `bot-ended`, `silence`, `time-limit`, `failed`, `shutdown`, `microphone-lost`, `lost`, or the reason given to `RealtimeVoiceSession.close(reason)`.
- `VoiceCallError.code`: `MICROPHONE_DENIED`, `MICROPHONE_NOT_FOUND`, `MICROPHONE_FAILED`, `NOT_SUPPORTED`, `NEEDS_CLICK`, `LINK_INVALID`, `LINK_EXPIRED`, `LINK_USED`, `UNREACHABLE`, `CANCELLED`. An error of your own function arrives as it is.
- A page with a `csp` on the same origin needs nothing more. From another origin, it adds yours: `connect-src wss://app.example.com` and `script-src https://app.example.com`. If the site sends `Permissions-Policy`, it must allow `microphone`.
- **Interruptions.** When a sound comes while the bot speaks, it lowers its voice at once, and stops only if it was a voice of 250 ms or more, at the end of the syllable and fading out; the model is told how much of the answer was heard. After a shorter sound it goes on as before. `answer(call, { turnDetection: { interruptAfterMs: 500 } })` asks for more voice, so that an "aha" does not stop it. On the phone it does not lower its voice, and stops at once when it is sure.
- **When the caller has finished** is decided by what they say, so the bot waits longer for who stops to think ("umm…", "let me see…"). `turnDetection: { eagerness: 'low' }` waits even more, and `'high'` less. `silenceMs`, `threshold` or `prefixPaddingMs` go back to deciding it only by the silence. If they only hesitated, the model has the built-in `wait_for_user` to go on listening without a word; say in `workflow` when to be silent, such as "If they are only thinking aloud, say nothing and wait". A click without a voice is not answered.
- **When nobody speaks** for 10 seconds, the bot asks if they are still there; after 10 more it says goodbye and hangs up. If the conversation was already over, it hangs up without asking. `answer(call, { silenceSeconds: 30 })` changes how long, and `false` turns it off: then only the limit of the call (`maxSeconds`) ends it, and `@twilioVoice` has none unless you set it. What the bot or a tool takes does not count, and a caller who asks for a moment gets about two minutes.
- **When the model does not answer** in 20 seconds the call ends, as when the provider fails: nobody is left listening to silence.
- **If the bot stops and nobody spoke**, its microphone heard a noise, or the bot itself in the loudspeakers. `DEBUG=wabot:realtime-voice-session:debug` logs each interruption with what was left unheard (`unheardMs`), and each turn of the caller with how much voice it had (`voiceMs`) and if it was answered. `noiseReduction` is `far_field` by default, for laptops; `near_field` is for headsets and `false` turns it off.
- A phone that locks its screen may stop the microphone; without audio for 20 seconds, the app ends the call.
- Behind a proxy, let it pass WebSockets at the channel's path.

**To try the phone bot without calling**, put `@webVoice()` on the same method as `@twilioVoice` or `@connectable`: the same mindset, tools and voice answer. The tools run for real; `connection.channelName === webVoiceChannelName` says that it comes from a page.

**When the users of the app change how the bot behaves**, let each change be a version that must pass tests before it answers: `@mindset({ behavior })`, in `wabot-managed-voice-agents`. `behaviors.testCall(id, version)` gives the link to talk to a draft, and there no real tool runs.

## Recording the calls — `CallRecordings`

`record` keeps the audio of a call, by phone or from a page and with any voice:

```typescript
await this.assistant.answer(call, {
  greeting: 'Saluda, avisa que la llamada se graba y pregunta en qué puedes ayudar.',
  record: { keepDays: 90, metadata: { campaign: 'renewals' } }, // or true
})
```

**Say that it is recorded.** The framework tells nobody, and in many places recording without telling is illegal. It is a condition like any other: `record: channel.metadata.record === 'yes'` lets an administrator turn it on for their number.

Each one is a WAV file with the caller on the left and the bot on the right, at the moment each was heard: what the bot had left to say when it was interrupted is not in it. It takes 1 MB a minute, with the quality of a phone.

```typescript
@restController('/api/recordings')
@jwtGuard()
export class RecordingsController {
  constructor(
    private recordings: CallRecordings,
    private auth: Auth<{ teamId: string }>,
    @inject(EXPRESS_RES) private res: Response, // from 'express'
  ) {}

  @onGet() // newest first, 50 at a time; also { channelId, limit, before: Date }
  async list() {
    const { teamId } = this.auth.require()
    return (await this.recordings.list({ metadata: { teamId } })).map(toDto)
  }

  @onGet('/:id/audio') // <audio controls preload="none" src="/api/recordings/…/audio">
  async audio({ id }: RecordingRequest) {
    await this.recordings.send(await this.own(id), this.res)
  }

  @onDelete('/:id') // the audio too
  async remove({ id }: RecordingRequest) {
    await this.recordings.delete(await this.own(id))
  }

  /** The recording, only if it is of the team of who asks. */
  private async own(id: string): Promise<CallRecording> {
    const recording = await this.recordings.find(id)
    if (recording?.metadata.teamId !== this.auth.require().teamId) {
      throw new CustomError({ httpCode: 404, message: 'Recording not found' })
    }
    return recording
  }
}
```

- A `CallRecording` has `callId`, `from`, `to`, `direction`, `channelName`, `channelId`, `createdAt`, `seconds`, `status`, `expiresAt` and `metadata`. Its `metadata` is the one of the connected channel, of the link of the web call and of `record`, so each team finds its own.
- Link it with what the tools stored during the call by `callId`, which `CurrentCall` has.
- `status`: `recording` while the call goes on, then `ready`; `failed` if the audio could not be kept, which the log explains and the call does not notice. One that stays in `recording` is of an app that died: its audio is there up to that moment.
- `<audio>` sends cookies but no `Authorization` header. If your page logs in with a header, get the audio with `fetch` and play `URL.createObjectURL(await response.blob())`.
- `read(recording)` gives the file, for example to transcribe it.
- After `keepDays` nobody gets it, and it is deleted the next time that the app records or lists. Without it, it is kept until you delete it.

**Where the audio is kept.** In development, in `.wabot/recordings`. In production it is the disk of the app: set `WABOT_RECORDINGS_DIR` to a volume that stays between deploys and that all the instances share, or keep it in a bucket with a `RecordingStore` of yours:

```typescript
import { Readable } from 'node:stream'
import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, S3Client } from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { container, RecordingStore, singleton } from '@wabot-dev/framework'

@singleton()
export class BucketRecordingStore extends RecordingStore {
  private s3 = new S3Client({}) // the AWS_* variables

  async write(id: string, audio: AsyncIterable<Buffer>) {
    const params = { ...this.file(id), Body: Readable.from(audio), ContentType: 'audio/wav' }
    await new Upload({ client: this.s3, params }).done()
  }

  async read(id: string) {
    try {
      const { Body } = await this.s3.send(new GetObjectCommand(this.file(id)))
      return Buffer.from(await Body!.transformToByteArray())
    } catch (error) {
      if (error instanceof NoSuchKey) return undefined
      throw error
    }
  }

  async delete(id: string) {
    await this.s3.send(new DeleteObjectCommand(this.file(id)))
  }

  private file(id: string) {
    return { Bucket: process.env.RECORDINGS_BUCKET!, Key: `calls/${id}.wav` }
  }
}

container.register(RecordingStore, { useClass: BucketRecordingStore })
```

`audio` comes while the call goes on, a piece each second, so a long call does not fill the memory. Keep the bucket private, and give the audio through `CallRecordings`: the length of the file is written when it is read.

## Outbound — `TwilioCalls`

Dial from anywhere that is not a voice channel — a `@commandHandler`, a REST controller, a cron job, a service — via `TwilioCalls.initiate`:

```typescript
import { TwilioCalls } from '@wabot-dev/framework'

const { callId } = await TwilioCalls.initiate({
  to: '+573001112233', // E.164 with country code; formatting is stripped, no country assumed
  from: '+15551112222', // caller-ID; selects both the account and the channel
  greeting: 'Recuérdale la cita de mañana y despídete.',
})
```

`TwilioCalls.initiate` is a static entry point — no `container.resolve`, and **no controller reference** (so app code never imports a voice controller and risks a dependency cycle). The `from` number decides everything: it picks the **account** (credentials, via `TwilioAccountRegistry`) _and_ the **channel** — the call dials through the `@twilioVoice` whose `numbers` include `from`, so it's answered by the same flow that answers inbound calls to that number. Because the config comes from the channel itself, an outbound call always dials that channel's real `webhookPath` — it can't drift and leave the caller hearing silence.

**Single channel (the common case):** `from` is optional and only picks credentials; the lone channel answers. You don't need `numbers` at all.

**Several channels:** give each `@twilioVoice` the `numbers` it serves, then pass a matching `from`:

```typescript
@twilioVoice({ publicBaseUrl: str`public.base.url`, webhookPath: '/voice/pqrs/incoming',  numbers: ['+576011110000'] })
@twilioVoice({ publicBaseUrl: str`public.base.url`, webhookPath: '/voice/salud/incoming', numbers: ['+576012220000'] })

await TwilioCalls.initiate({ to, from: '+576011110000', greeting: '…' }) // → PQRS flow
await TwilioCalls.initiate({ to, from: '+576012220000', greeting: '…' }) // → salud flow
```

A `from` that no channel declares (or an omitted `from` with several channels) throws, listing the channels — it never silently dials the wrong flow.

`initiate` just dials — on answer Twilio fetches the channel's webhook, so the call runs through the media bridge. **Consent / who-may-be-called is the application's policy**; gate it before calling `initiate` (the framework does not).

### Multiple numbers / accounts — `TwilioAccountRegistry`

```typescript
import { container, TwilioAccountRegistry } from '@wabot-dev/framework'

const accounts = container.resolve(TwilioAccountRegistry)
accounts.register({ accountSid: 'AC_sales', authToken: '…', numbers: ['+15551112222'] })
accounts.register({
  accountSid: 'AC_support',
  authToken: '…',
  numbers: ['+573001112233', '+573004445566'],
})
```

Registering an account again replaces its token and adds the numbers to those it had; `accounts.unregister('AC_sales')` forgets the account and its numbers.

Each outbound call dials with the credentials of the account that owns its `from` (matched format-insensitively). The single env account (`TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_NUMBER`) is registered automatically, so `initiate({ to })` with no `from` uses the first registered number. `from` selects credentials here and, independently, the channel via `@twilioVoice({ numbers })` above — the two registries answer different questions (which account vs. which webhook), so a number generally appears in both.

### AI-initiated calls — `InitiateCallTools`

Add `InitiateCallTools` to a mindset's `tools` to let the bot place a call mid-conversation (tool `iniciarLlamada`). It dials through `TwilioCalls.initiate` with no `from`, so the same consent gate applies — and, like any `from`-less call, it needs a single unambiguous channel.

## The realtime engine (providers)

Engines carry `@realtimeVoiceEngine({ provider: 'name' })` and implement `IRealtimeVoiceEngine`. One that answers in text (`output: 'text'`, `onText`) can be heard with the voice of another provider. One with `onSpeechStopped` neither stops nor answers by itself, so noises do not cut the bot; without it, any sound does, and the bot does not notice by itself that nobody speaks (give `silenceSeconds` if yours can tell). `truncate` lets the model know how much was heard. The framework ships `OpenaiRealtimeVoiceEngine` (`provider: 'openai'`), which opens the model it is given in `IRealtimeVoiceSessionConfig.model`, bridging Twilio Media Streams (G.711 μ-law 8 kHz) and web calls (PCM 24 kHz) end to end.

`run()` selects it automatically when `OPENAI_API_KEY` is set, or users bring their key (`wabot-user-keys`). To wire manually (outside the runner):

```typescript
import {
  runRealtimeVoiceEngines,
  runVoiceControllers,
  OpenaiRealtimeVoiceEngine,
} from '@wabot-dev/framework'
runRealtimeVoiceEngines([OpenaiRealtimeVoiceEngine])
runVoiceControllers([VoiceController])
```

`runRealtimeVoiceEngines` binds a `UnionRealtimeVoiceEngine` dispatching by the `provider` of the model; without one, the first engine registered.

## Chat voice notes (unrelated to Twilio)

A **chat** mindset that declares `speechToText` / `textToSpeech` in `models()` will transcribe inbound audio messages and reply with synthesized voice — handled by `ChatBot`, with the audio adapters auto-loaded by the runner. Only Telegram and `@socket` send the audio: in the other channels the text goes alone. The voice is `voice` in `textToSpeech`: `[{ provider: 'elevenlabs', model: 'eleven_flash_v2_5', voice }]`, or any other of the providers above. This is separate from the phone-call channel above. See `wabot-chat` / `wabot-mindset`.

## Rules

- Keep controllers thin: pick a bot (optionally by `call.connection.to`) and `await bot.answer(call, { greeting })`. Business logic lives in modules/services.
- `@voiceBot(Mindset)` is a parameter decorator — constructors only. Prefer one controller routing between several `@voiceBot(...)` over many controllers.
- Never make a web call link in a public endpoint without a limit, nor put secrets in the page: the link is the only thing it needs.
- Register more than one `@twilioVoice` only with **distinct** `webhookPath` and `mediaPath` (two channels on one `mediaPath` fail at startup), and give each its own `numbers` so outbound calls can pick a channel by `from`.
- Enable `verifySignature` in production: `connection.from` can only be trusted with it on. The signature covers the exact public URL, so `publicBaseUrl` must match the one Twilio calls. The app logs a warning at startup when it is off in production.
- The bot hangs up with the built-in `end_call`: it calls it when the conversation is over, and then it is asked for its last words, with your whole prompt and no tools. The call ends a second after they are heard, unless the caller says something. So do not ask for a goodbye before hanging up in `workflow`, or it says it twice; say what it must confirm before ending: that the appointment was made, with its day and hour.
- If the call cannot be answered (the engine fails, the method throws), the framework hangs up. On shutdown it takes no new calls (503, so Twilio uses the number's fallback URL) and gives those in progress `WABOT_HTTP_DRAIN_TIMEOUT_SECONDS` (10 in production) before hanging up.
- Consent is yours to enforce — check it before `initiate`, never assume the framework gates calls.
- Multi-instance: outbound per-call greeting routing uses an in-process `OutboundCallIntents`, so dial from one instance or use sticky routing. Inbound has no such constraint.

## Testing

Unit-test outbound by overriding the protected `TwilioCallService.createCall` (no network) and asserting the dialed `to`/`from`/credentials — see `TwilioCallService.unit.test.ts`. `TwilioAccountRegistry` and `isValidTwilioSignature` have focused unit tests. `twilioVoice.integration.test.ts` exercises the real webhook + media bridge and real Twilio/OpenAI, gated by env (`OPENAI_API_KEY`, Twilio creds, `PUBLIC_BASE_URL`). See the `wabot-testing` skill.
