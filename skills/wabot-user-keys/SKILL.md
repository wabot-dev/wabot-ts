---
name: wabot-user-keys
description: Use when the users of a Wabot app bring their own OpenAI, Anthropic or ElevenLabs API key (BYOK), so that their chats, agents, calls and voice notes are paid by their account and not by the app's. Covers userKeys in @mindset / @agent, openaiKey(), anthropicKey() and elevenLabsKey(), the ProviderKeys service (options, connect, replace, remove), ProviderKeyRepository and metadata, keyId in models(), what happens when a key fails, writing your own IProviderKeyKind, acceptsApiKey in an adapter, and createProviderKeysHarness.
---

# Keys that users bring

By default every model is used with the app's key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `ELEVENLABS_API_KEY`). Use `userKeys` when **each customer brings their own**. You declare which providers, and say in `models()` which key each model uses. The framework checks the key with the provider, stores it sealed, uses it, and keeps its status. The page and who may use it are the app's.

## 1. Declare which keys, and use them — `userKeys`, `keyId`

```typescript
import { anthropicKey, type IMindset, mindset, openaiKey } from '@wabot-dev/framework'

const VOICE_MODEL = 'gpt-realtime-2.1'

@mindset({ userKeys: [openaiKey({ realtime: VOICE_MODEL }), anthropicKey()] })
export class ReceptionMindset implements IMindset {
  constructor(private team: CurrentTeam) {} // yours: whose chat or call this is

  async models() {
    const { openaiKeyId, anthropicKeyId } = await this.team.settings()
    return {
      realtime: [{ model: VOICE_MODEL, keyId: openaiKeyId }],
      llm: [{ model: 'claude-sonnet-5-6', keyId: anthropicKeyId }],
    }
  }
  // describe() ...
}
```

- `keyId` is the id that `connect` gave: store it in your own record. The provider is the one of the key, so `provider` is not needed.
- **Without `keyId` the app's key is used, and the app pays.** If a team must bring its key, do not leave it `undefined`: throw an error that says so, or do not let the team turn the bot on until it has one.
- It works for everything that goes through `models()`: `llm`, `visionLlm`, `realtime`, `speechToText` and `textToSpeech`, in mindsets and in agents (`@agent({ userKeys })`).
- The voice of a call has its own: `realtime: [{ model, keyId: openaiKeyId, voice: { model: 'eleven_flash_v2_5', voice, keyId: elevenLabsKeyId } }]` (`wabot-voice`).
- `@mindset({ cache })` with `userKeys` needs `cacheKey()` (`wabot-mindset`), and throws without it: the key of the first team would pay for everybody. `keyId` is cached with the rest: `mindsets.invalidate(ReceptionMindset, key)` when it changes. `replace` keeps the id, so it needs nothing.

| Kind                       | Its models                           | How the key is checked                                                    |
| -------------------------- | ------------------------------------ | ------------------------------------------------------------------------- |
| `openaiKey({ realtime })`  | Calls, chats, agents and voice notes | Opens a session with that model and closes it: the key **and** its access |
| `openaiKey()`              | The same                             | Lists the models: only that the key is valid                              |
| `anthropicKey()`           | Chats and agents                     | Lists the models                                                          |
| `elevenLabsKey({ model })` | The voice of calls and voice notes   | Lists its voices and says a word with that model: it costs 3 characters   |
| `elevenLabsKey()`          | The same                             | Lists its voices                                                          |

The other checks generate nothing. A **restricted** key needs permission for what the check uses: Realtime or listing models in OpenAI, reading voices and text to speech in ElevenLabs.

`run()` loads the adapter of each provider in `userKeys`, also when the app has no key of its own. Install its package as usual (`npm install openai @anthropic-ai/sdk`).

## 2. Offer it — `ProviderKeys`

`ProviderKeys` knows nothing about users. **Check who asks and whose key it is**, with `metadata`. Ask for the key in a page, **never in the chat with the bot**: it would stay in the conversation and reach the model.

```typescript
import {
  Auth,
  CustomError,
  isNotEmpty,
  isSecret,
  isString,
  jwtGuard,
  onDelete,
  onGet,
  onPost,
  onPut,
  type ProviderKey,
  ProviderKeyRepository,
  ProviderKeys,
  restController,
  type Secret,
} from '@wabot-dev/framework'

export class ConnectKeyRequest {
  @isString() @isNotEmpty() provider!: string
  @isSecret() key!: Secret
}
export class KeyRequest {
  @isString() @isNotEmpty() id!: string
}
export class ReplaceKeyRequest extends KeyRequest {
  @isSecret() key!: Secret
}

@restController('/api/keys')
@jwtGuard()
export class KeysController {
  constructor(
    private keys: ProviderKeys,
    private repository: ProviderKeyRepository,
    private auth: Auth<{ teamId: string }>,
  ) {}

  @onGet('/options') // [{ provider: 'openai', title: 'OpenAI' }, ...]
  options() {
    return this.keys.options(ReceptionMindset)
  }

  @onGet()
  async list() {
    const { teamId } = this.auth.require()
    return (await this.repository.findByMetadata({ teamId })).map(toView)
  }

  @onPost()
  async connect({ provider, key }: ConnectKeyRequest) {
    const { teamId } = this.auth.require()
    const connected = await this.keys.connect({
      to: ReceptionMindset,
      provider,
      key,
      metadata: { teamId },
    })
    // Store connected.id where models() reads it.
    return toView(connected)
  }

  @onPut('/:id') // a new key in the place of the old one: whoever uses it does not change
  async replace({ id, key }: ReplaceKeyRequest) {
    await this.mine(id)
    return toView(await this.keys.replace(id, { to: ReceptionMindset, key }))
  }

  @onDelete('/:id') // the models that use it stop answering
  async remove({ id }: KeyRequest) {
    await this.mine(id)
    await this.keys.remove(id)
  }

  private async mine(id: string) {
    const key = await this.repository.find(id)
    if (key?.metadata.teamId !== this.auth.require().teamId) {
      throw new CustomError({ httpCode: 404, message: 'There is no such key' })
    }
  }
}

/** The key itself never comes back: `hint` is its last 4 characters. */
function toView({ id, provider, hint, status, lastError }: ProviderKey) {
  return { id, provider, name: `…${hint}`, status, problem: lastError }
}
```

The same check is due wherever a `keyId` is chosen: a team that sends the id of another's key would spend its credit.

| `code`                      | HTTP | Meaning                                                              |
| --------------------------- | ---- | -------------------------------------------------------------------- |
| `PROVIDER_KEY_NOT_OFFERED`  | 400  | That provider is not in the `userKeys` of `to`                       |
| `PROVIDER_KEY_INVALID`      | 400  | It is not a key: empty, cut, or with spaces inside                   |
| `PROVIDER_KEY_REJECTED`     | 422  | The provider refuses it. `humanMessage` says why                     |
| `PROVIDER_KEY_NOT_VERIFIED` | 502  | The provider did not answer: try again                               |
| `SECRETS_KEY_MISSING`       | 503  | `WABOT_SECRETS_KEY` is not set                                       |
| `PROVIDER_KEY_FAILED`       | 503  | In a chat or a call: the key failed, was removed, or no longer opens |

## 3. When a key fails

- **The app's key never takes its place.** The next model of the list is tried; if there is none, the chat or the call fails with `PROVIDER_KEY_FAILED`. To pay for it yourself in that case, say so: `llm: [{ model, keyId }, { provider: 'openai', model }]`.
- The key becomes `failing`, with the reason in `lastError`, when the provider refuses it, its account has no credit or reached its limit, or it has no permission. It is still tried, and is `active` again as soon as it works: adding credit is enough.
- An error of another kind (the provider is down, the model does not exist, too many requests) does not change its status.

## What it needs

`WABOT_SECRETS_KEY` (`openssl rand -base64 32`) seals the keys; without it nobody can connect one. Losing it means asking every user for theirs again: `wabot-ops` explains how to rotate it. The keys are in `wabot.provider_key`, managed by the framework.

A request with the key of a user carries nothing of the app's account: neither its organization and project, nor the address of `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL`, nor the headers of `OPENAI_CUSTOM_HEADERS`. It goes to the provider itself.

## Another provider

A kind says how to check a key, and the adapter of that `provider` must use the one of each request:

```typescript
import {
  chatAdapter,
  type IChatAdapter,
  type IChatAdapterNextItemsReq,
  type IProviderKeyKind,
  ProviderKeyRejectedError,
} from '@wabot-dev/framework'

export const acmeKey = (): IProviderKeyKind => ({
  provider: 'acme',
  title: 'Acme',
  async verify(key) {
    const response = await fetch('https://api.acme.example/me', {
      headers: { authorization: `Bearer ${key.reveal()}` },
    })
    if (response.status === 401) throw new ProviderKeyRejectedError('Acme does not accept this key')
    if (!response.ok) throw new Error(`it answered ${response.status}`)
  },
})

@chatAdapter({ provider: 'acme' })
export class AcmeChatAdapter implements IChatAdapter {
  readonly acceptsApiKey = true // it uses req.apiKey: without this, it is never used with the keys of users

  async nextItems(req: IChatAdapterNextItemsReq) {
    const key = req.apiKey?.reveal() ?? process.env.ACME_API_KEY
    // ...
  }
}
```

Let the errors of the provider out with their HTTP `status` (or as the `cause` of yours): that is how a refused key is told from other failures. The adapters of Google, OpenRouter, DeepSeek and xAI do not take the keys of users yet.

## Testing

```typescript
import { createProviderKeysHarness } from '@wabot-dev/framework/testing'

const harness = createProviderKeysHarness()
const key = await harness.keys.connect({
  to: ReceptionMindset,
  provider: 'openai',
  key: 'sk-for-tests',
})
harness.repository // ProviderKeyRepository
harness.refuse('It was revoked') // the provider refuses the next key
```

Every key is accepted and no request leaves the test. Give the service to the app's code: `register: [[ProviderKeys, harness.keys]]`. The bot harnesses use a scripted model, so a `keyId` in `models()` needs no key: `harness.adapter.requests[0].models` says which one was asked for.
