import assert from 'node:assert/strict'
import test, { after, beforeEach, describe } from 'node:test'

import { AnthropicChatAdapter } from '@/addon/chat-bot/anthropic'
import {
  OpenaiAudioSpeechSynthesizer,
  OpenaiAudioTranscriber,
  OpenaiChatAdapter,
} from '@/addon/chat-bot/openia'
import { Env } from '@/core/env'
import { container } from '@/core/injection'
import { Secret } from '@/core/secrets'
import { keyProblem } from '@/feature/provider-key/keyProblem'
import { IChatAdapterNextItemsReq } from '@/feature/chat-bot'
import { ProviderKeyKindStore, ProviderKeyRejectedError } from '@/feature/provider-key'
import { anthropicKey } from './anthropicKey'
import { openaiKey } from './openaiKey'

// What an app may have for its own account. None of it may go with a user's key.
const APP = {
  OPENAI_API_KEY: 'sk-app-openai',
  OPENAI_ORG_ID: 'org-of-the-app',
  OPENAI_PROJECT_ID: 'proj-of-the-app',
  OPENAI_BASE_URL: 'https://gateway.app.test/openai',
  OPENAI_CUSTOM_HEADERS: 'X-Gateway-Token: token-of-the-app\nAuthorization: Basic sk-app-gateway',
  ANTHROPIC_API_KEY: 'sk-app-anthropic',
  ANTHROPIC_AUTH_TOKEN: 'token-of-the-app',
  ANTHROPIC_BASE_URL: 'https://gateway.app.test/anthropic',
}
const previous = { ...process.env }
Object.assign(process.env, APP)

let requests: { url: string; headers: Headers }[] = []
let answer: () => Response = () => Response.json({})
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init)
  // How the OpenAI SDK finds out whether files can be sent: nothing leaves.
  if (request.url.startsWith('data:')) return realFetch(input, init)
  requests.push({ url: request.url, headers: request.headers })
  return answer()
}
beforeEach(() => {
  requests = []
})
after(() => {
  globalThis.fetch = realFetch
  for (const name of Object.keys(APP)) {
    if (previous[name] === undefined) delete process.env[name]
    else process.env[name] = previous[name]
  }
})

const apiKey = new Secret('sk-of-ana-1234')
const req = (over: Partial<IChatAdapterNextItemsReq> = {}): IChatAdapterNextItemsReq => ({
  models: [{ model: 'm' }],
  systemPrompt: '',
  tools: [],
  prevItems: [{ type: 'humanMessage', humanMessage: { text: 'hola' } }],
  ...over,
})
const openaiReply = () =>
  Response.json({ output: [], usage: { input_tokens: 1, output_tokens: 1 } })
const anthropicReply = () =>
  Response.json({ content: [], usage: { input_tokens: 1, output_tokens: 1 } })

describe('a request with the key of a user', () => {
  test('to OpenAI carries nothing of the account of the app', async () => {
    const audio = { model: 'm', apiKey, audio: Buffer.from('x') }
    answer = openaiReply
    await new OpenaiChatAdapter().nextItems(req({ apiKey }))
    answer = () => new Response('hola')
    await new OpenaiAudioTranscriber().transcribe(audio)
    await new OpenaiAudioSpeechSynthesizer().synthesize({ ...audio, voice: 'alloy', text: 'hola' })

    assert.deepEqual(
      requests.map(({ url }) => url),
      ['responses', 'audio/transcriptions', 'audio/speech'].map(
        (path) => `https://api.openai.com/v1/${path}`,
      ),
    )
    for (const { headers } of requests) {
      assert.equal(headers.get('authorization'), 'Bearer sk-of-ana-1234')
      assert.doesNotMatch(JSON.stringify([...headers]), /of-the-app|sk-app/)
    }
  })

  test('goes on with the next model if the key may not use the first one', async () => {
    const answers = [
      Response.json({ error: { message: 'no access', code: 'model_not_found' } }, { status: 403 }),
      openaiReply(),
    ]
    answer = () => answers.shift()!
    const models = [{ model: 'new' }, { model: 'old' }]
    const { usage } = await new OpenaiChatAdapter().nextItems(req({ apiKey, models }))
    assert.ok(usage)
    assert.equal(requests.length, 2)
  })

  test('a voice that fails says if it is for the key', async () => {
    answer = () =>
      Response.json({ error: { message: 'no', code: 'invalid_api_key' } }, { status: 401 })
    const speech = { model: 'm', apiKey, voice: 'alloy', text: 'hola' }
    const error = await new OpenaiAudioSpeechSynthesizer().synthesize(speech).catch((e) => e)
    assert.ok(keyProblem(error))
  })

  test('to Anthropic carries nothing of the account of the app', async () => {
    answer = anthropicReply
    await new AnthropicChatAdapter(new Env()).nextItems(req({ apiKey }))
    const [{ url, headers }] = requests
    assert.equal(url, 'https://api.anthropic.com/v1/messages')
    assert.equal(headers.get('x-api-key'), 'sk-of-ana-1234')
    assert.equal(headers.get('authorization'), null)
  })

  test('without one, everything is as before', async () => {
    answer = openaiReply
    await new OpenaiChatAdapter().nextItems(req())
    answer = anthropicReply
    await new AnthropicChatAdapter(new Env()).nextItems(req())
    const [openai, anthropic] = requests
    assert.equal(openai.url, 'https://gateway.app.test/openai/responses')
    assert.equal(openai.headers.get('authorization'), 'Basic sk-app-gateway')
    assert.equal(openai.headers.get('x-gateway-token'), 'token-of-the-app')
    assert.equal(openai.headers.get('openai-organization'), 'org-of-the-app')
    assert.match(anthropic.url, /^https:\/\/gateway\.app\.test\/anthropic/)
    assert.equal(anthropic.headers.get('x-api-key'), 'sk-app-anthropic')
  })
})

describe('an app without keys of its own', () => {
  const adapters = [
    ['OPENAI_API_KEY', () => new OpenaiChatAdapter()],
    ['ANTHROPIC_API_KEY', () => new AnthropicChatAdapter(new Env())],
  ] as const

  test('fails to start as before, unless users bring theirs', async () => {
    for (const [name, create] of adapters) {
      delete process.env[name]
      try {
        assert.throws(create)
      } finally {
        process.env[name] = APP[name]
      }
    }
    container.resolve(ProviderKeyKindStore).save(class Bot {}, [openaiKey(), anthropicKey()])
    for (const [name, create] of adapters) {
      delete process.env[name]
      try {
        const adapter = create()
        answer = name === 'OPENAI_API_KEY' ? openaiReply : anthropicReply
        await adapter.nextItems(req({ apiKey }))
        await assert.rejects(adapter.nextItems(req()), new RegExp(`${name} is not set`))
      } finally {
        process.env[name] = APP[name]
      }
    }
  })
})

describe('the check of a key', () => {
  test('lists the models of the provider, with that key alone', async () => {
    answer = () => Response.json({ data: [] })
    await openaiKey().verify(apiKey)
    await anthropicKey().verify(apiKey)
    const [openai, anthropic] = requests
    assert.equal(openai.url, 'https://api.openai.com/v1/models')
    assert.equal(openai.headers.get('authorization'), 'Bearer sk-of-ana-1234')
    assert.equal(anthropic.url, 'https://api.anthropic.com/v1/models?limit=1')
    assert.equal(anthropic.headers.get('x-api-key'), 'sk-of-ana-1234')
    assert.ok(anthropic.headers.get('anthropic-version'))
  })

  test('tells a refused key from a provider that is down', async () => {
    for (const kind of [openaiKey(), anthropicKey()]) {
      answer = () => Response.json({ error: { type: 'authentication_error' } }, { status: 401 })
      await assert.rejects(kind.verify(apiKey), ProviderKeyRejectedError)
      answer = () => new Response('<html>Bad gateway</html>', { status: 502 })
      await assert.rejects(
        kind.verify(apiKey),
        (error: Error) => !(error instanceof ProviderKeyRejectedError) && /502/.test(error.message),
      )
    }
  })
})
