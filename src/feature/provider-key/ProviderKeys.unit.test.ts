import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test, { beforeEach, describe } from 'node:test'

import { InMemoryLocker } from '@/addon/lock'
import { Env } from '@/core/env'
import { container } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Secret } from '@/core/secrets'
import { Agent, agent } from '@/feature/agent'
import {
  ChatAdapterRegistry,
  IChatAdapter,
  IChatAdapterNextItemsReq,
  UnionAudioTranscriber,
  AudioAdapterRegistry,
  UnionChatAdapter,
} from '@/feature/chat-bot'
import { IMindsetModelRef, Mindset, mindset } from '@/feature/mindset'
import {
  IProviderKeyKind,
  keyProblem,
  ProviderKeyRejectedError,
  ProviderKeyRepository,
  ProviderKeys,
} from '@/feature/provider-key'
import {
  IRealtimeVoiceSessionConfig,
  RealtimeVoiceEngineRegistry,
  UnionRealtimeVoiceEngine,
} from '@/feature/voice-call'
import { createProviderKeysHarness, useMemoryRepositories } from '@/testing'

process.env.WABOT_SECRETS_KEY = randomBytes(32).toString('base64')
useMemoryRepositories()
container.registerInstance(Locker, new InMemoryLocker())
container.registerInstance(Env, new Env())

/** Keys that the provider refuses, with the error that its adapter gets. */
const refused = new Map<string, unknown>()

const acme: IProviderKeyKind = {
  provider: 'acme',
  title: 'Acme',
  async verify(key) {
    const error = refused.get(key.reveal())
    if (error) throw error
  },
}

@mindset({ userKeys: [acme] })
class Reception extends Mindset {}
@agent({ userKeys: [acme] })
class Specialist extends Agent {}
@mindset({})
class WithoutKeys extends Mindset {}

const keys = container.resolve(ProviderKeys)
const repository = container.resolve(ProviderKeyRepository)

beforeEach(() => refused.clear())

function connect(key = 'sk-user-1234', metadata: Record<string, string> = {}) {
  return keys.connect({ to: Reception, provider: 'acme', key, metadata })
}

const rejects = (code: string, httpCode: number) => (error: any) => {
  assert.equal(error.code, code, error)
  assert.equal(error.httpCode, httpCode)
  return true
}

describe('ProviderKeys', () => {
  test('offers what @mindset and @agent say, and nothing else', async () => {
    assert.deepEqual(keys.options(Reception), [{ provider: 'acme', title: 'Acme' }])
    assert.deepEqual(keys.options(Specialist), [{ provider: 'acme', title: 'Acme' }])
    assert.throws(() => keys.options(WithoutKeys), /WithoutKeys has no userKeys/)
    for (const req of [
      { to: WithoutKeys, provider: 'acme', key: 'sk-user-1234' },
      { to: Reception, provider: 'other', key: 'sk-user-1234' },
    ]) {
      await assert.rejects(keys.connect(req), rejects('PROVIDER_KEY_NOT_OFFERED', 400))
    }
    assert.throws(
      () => mindset({ userKeys: [acme, acme] })(class Twice {} as any),
      /'acme' is twice/,
    )
  })

  test('stores it sealed, and shows only its end', async () => {
    const key = await connect('  sk-user-very-secret-9876\n', { teamId: 't1' })
    const stored = await repository.findOrThrow(key.id)
    assert.equal(stored.provider, 'acme')
    assert.equal(stored.status, 'active')
    assert.equal(stored.hint, '9876')
    assert.doesNotMatch(JSON.stringify(stored), /very-secret/)
    assert.deepEqual(
      (await repository.findByMetadata({ teamId: 't1' })).map(({ id }) => id),
      [key.id],
    )
    assert.deepEqual(await repository.findByMetadata({ teamId: 't2' }), [])
    assert.deepEqual(await repository.findByMetadata({ teamId: undefined! }), [])
  })

  test('stores nothing that is no key, or that the provider refuses or cannot check', async () => {
    const before = (await repository.findAll()).length
    for (const key of [
      '',
      'short',
      'sk-two words-here',
      'sk-with\nnewline-inside',
      'clave-ñandú-larga',
    ]) {
      await assert.rejects(connect(key), (error: any) => {
        assert.ok(!key || !error.message.includes(key), 'the key is not in the error')
        return rejects('PROVIDER_KEY_INVALID', 400)(error)
      })
    }
    refused.set('sk-revoked-1', new ProviderKeyRejectedError('It was revoked'))
    await assert.rejects(connect('sk-revoked-1'), rejects('PROVIDER_KEY_REJECTED', 422))
    refused.set('sk-timeout-1', new Error('connect ETIMEDOUT'))
    await assert.rejects(connect('sk-timeout-1'), rejects('PROVIDER_KEY_NOT_VERIFIED', 502))
    assert.equal((await repository.findAll()).length, before)
  })
})

class FakeAdapter implements IChatAdapter {
  readonly acceptsApiKey: boolean = true
  used: string[] = []
  async nextItems({ models, apiKey }: IChatAdapterNextItemsReq) {
    const key = apiKey?.reveal() ?? 'THE APP'
    this.used.push(`${models.map(({ model }) => model)} with ${key}`)
    const error = refused.get(key)
    if (error) throw error
    return {
      nextItems: [],
      usage: { provider: 'acme', model: 'm', inputTokens: 0, outputTokens: 0 },
    }
  }
}

describe('models with the key of a user', () => {
  const unauthorized = Object.assign(new Error('401 wrong key'), { status: 401 })

  function chat(adapter: IChatAdapter = new FakeAdapter()) {
    const registry = new ChatAdapterRegistry()
    registry.register('first', new FakeAdapter())
    registry.register('acme', adapter)
    const union = new UnionChatAdapter(registry)
    return (...models: IMindsetModelRef[]) =>
      union.nextItems({ models, systemPrompt: '', tools: [], prevItems: [] })
  }

  test('each one is used with its key, whose provider it takes', async () => {
    const [ana, luis] = [await connect('sk-ana-12345'), await connect('sk-luis-12345')]
    const adapter = new FakeAdapter()
    const ask = chat(adapter)
    await ask({ model: 'm1', keyId: ana.id }, { model: 'm2', keyId: ana.id })
    await ask({ model: 'm1', keyId: luis.id, provider: 'acme' })
    await ask({ model: 'm1', provider: 'acme' })
    assert.deepEqual(adapter.used, [
      'm1,m2 with sk-ana-12345',
      'm1 with sk-luis-12345',
      'm1 with THE APP',
    ])
  })

  test('a key that fails is never replaced by the one of the app', async () => {
    const key = await connect('sk-fails-1234')
    refused.set('sk-fails-1234', unauthorized)
    const adapter = new FakeAdapter()
    const ask = chat(adapter)

    await assert.rejects(ask({ model: 'm1', keyId: key.id }), rejects('PROVIDER_KEY_FAILED', 503))
    assert.deepEqual(adapter.used, ['m1 with sk-fails-1234'])

    // Unless models() says so.
    await ask({ model: 'm1', keyId: key.id }, { model: 'm1', provider: 'acme' })
    assert.deepEqual(adapter.used.slice(1), ['m1 with sk-fails-1234', 'm1 with THE APP'])
  })

  test('its status follows what happens, and it is still tried', async () => {
    const key = await connect('sk-status-1234')
    const ask = chat()
    const status = async () => {
      const { status, lastError, failingSince } = await repository.findOrThrow(key.id)
      return { status, lastError, since: failingSince !== undefined }
    }
    refused.set('sk-status-1234', unauthorized)
    await assert.rejects(ask({ model: 'm1', keyId: key.id }))
    assert.deepEqual(await status(), {
      status: 'failing',
      lastError: 'The provider does not accept the key: it is wrong, or was revoked',
      since: true,
    })
    refused.set(
      'sk-status-1234',
      Object.assign(new Error('429'), { status: 429, code: 'insufficient_quota' }),
    )
    await assert.rejects(ask({ model: 'm1', keyId: key.id }))
    assert.match((await status()).lastError!, /no credit left/)
    refused.clear()
    await ask({ model: 'm1', keyId: key.id })
    assert.deepEqual(await status(), { status: 'active', lastError: undefined, since: false })
  })

  test('what is not about the key does not mark it', async () => {
    const key = await connect('sk-fine-12345')
    const ask = chat()
    for (const status of [400, 404, 429, 500]) {
      const error = Object.assign(new Error('x'), { status })
      refused.set('sk-fine-12345', error)
      await assert.rejects(ask({ model: 'm1', keyId: key.id }), (thrown) => thrown === error)
    }
    assert.equal((await repository.findOrThrow(key.id)).status, 'active')
  })

  test('replaced, it is used at once; removed, it is not used any more', async () => {
    const key = await connect('sk-old-123456')
    const adapter = new FakeAdapter()
    const ask = chat(adapter)
    refused.set('sk-old-123456', unauthorized)
    await assert.rejects(ask({ model: 'm1', keyId: key.id }))
    refused.set('sk-bad-123456', new ProviderKeyRejectedError('no'))
    await assert.rejects(keys.replace(key.id, { to: Reception, key: 'sk-bad-123456' }))
    const replaced = await keys.replace(key.id, { to: Reception, key: new Secret('sk-new-123456') })
    assert.deepEqual([replaced.id, replaced.status, replaced.hint], [key.id, 'active', '3456'])
    await ask({ model: 'm1', keyId: key.id })
    assert.equal(adapter.used.at(-1), 'm1 with sk-new-123456')

    await keys.remove(key.id)
    await assert.rejects(ask({ model: 'm1', keyId: key.id }), /it was removed/)
    assert.equal(adapter.used.length, 2)
  })

  test('a failure of the old key, that arrives late, does not mark the new one', async () => {
    const key = await connect('sk-slow-12345')
    const adapter = new FakeAdapter()
    adapter.nextItems = async () => {
      await keys.replace(key.id, { to: Reception, key: 'sk-other-12345' })
      throw unauthorized
    }
    await assert.rejects(chat(adapter)({ model: 'm1', keyId: key.id }))
    assert.equal((await repository.findOrThrow(key.id)).status, 'active')
  })

  test('sealed with a master key that was lost, it asks for the key again', async () => {
    const key = await connect('sk-sealed-1234')
    const master = process.env.WABOT_SECRETS_KEY
    process.env.WABOT_SECRETS_KEY = randomBytes(32).toString('base64')
    try {
      await assert.rejects(chat()({ model: 'm1', keyId: key.id }), /give it again/)
    } finally {
      process.env.WABOT_SECRETS_KEY = master
    }
    assert.equal((await repository.findOrThrow(key.id)).status, 'failing')
  })

  test('an adapter that ignores the key of the request is not used with it', async () => {
    const key = await connect('sk-ignored-123')
    const adapter = new (class OldAdapter extends FakeAdapter {
      override readonly acceptsApiKey = false
    })()
    await assert.rejects(chat(adapter)({ model: 'm1', keyId: key.id }), /OldAdapter does not take/)
    assert.deepEqual(adapter.used, [])
    await assert.rejects(
      chat()({ model: 'm1', keyId: key.id, provider: 'first' }),
      /is of 'acme', and the model of 'first'/,
    )
  })

  test('voice notes and calls use it too', async () => {
    const key = await connect('sk-voice-12345')
    const heard: unknown[] = []
    const audio = new AudioAdapterRegistry()
    audio.registerTranscriber('acme', {
      acceptsApiKey: true,
      async transcribe({ apiKey, provider }) {
        heard.push([provider, apiKey?.reveal()])
        return { text: 'hola' }
      },
    })
    await new UnionAudioTranscriber(audio).transcribe({
      model: 't1',
      keyId: key.id,
      audio: Buffer.from(''),
    })
    assert.deepEqual(heard, [['acme', 'sk-voice-12345']])

    let opened: IRealtimeVoiceSessionConfig | undefined
    let fail: (error: unknown) => void = () => {}
    const engines = new RealtimeVoiceEngineRegistry()
    engines.register('acme', {
      acceptsApiKey: true,
      async open(config) {
        opened = config
        return { onError: (listener: typeof fail) => void (fail = listener) } as any
      },
    })
    const session = await new UnionRealtimeVoiceEngine(engines).open({
      model: 'v1',
      keyId: key.id,
      instructions: '',
      tools: [],
      audioFormat: 'g711_ulaw',
    })
    assert.deepEqual([opened?.provider, opened?.apiKey?.reveal()], ['acme', 'sk-voice-12345'])

    // Without credit the session opens, and fails when the bot is to speak.
    const errors: unknown[] = []
    session.onError((error) => errors.push(error))
    fail(Object.assign(new Error('no credit'), { code: 'credit_balance_exhausted' }))
    assert.equal(errors.length, 1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.match((await repository.findOrThrow(key.id)).lastError!, /no credit left/)
  })
})

test('keyProblem reads the errors that OpenAI and Anthropic document', () => {
  const anthropic = (status: number, type: string, code?: string) => ({
    status,
    error: { type: 'error', error: { type, details: code && { error_code: code } } },
  })
  const about = (error: unknown) => {
    const problem = keyProblem(error)
    return problem && /credit|permission|accept/.exec(problem)![0]
  }
  assert.equal(about({ status: 401 }), 'accept')
  assert.equal(about({ code: 'invalid_api_key' }), 'accept')
  assert.equal(about(new Error('wrapped', { cause: { status: 401 } })), 'accept')
  assert.equal(about(anthropic(402, 'billing_error')), 'credit')
  assert.equal(about(anthropic(429, 'rate_limit_error', 'enforced_spend_limit_reached')), 'credit')
  assert.equal(about({ status: 429, code: 'project_spend_limit_exceeded' }), 'credit')
  assert.equal(about(anthropic(403, 'permission_error')), 'permission')
  for (const other of [anthropic(429, 'rate_limit_error'), { status: 500 }, new Error('x'), null]) {
    assert.equal(about(other), undefined)
  }
})

test('createProviderKeysHarness accepts any key, and asks no provider', async () => {
  const harness = createProviderKeysHarness()
  refused.set('sk-anything-1', new Error('the provider was asked'))
  const key = await harness.keys.connect({ to: Reception, provider: 'acme', key: 'sk-anything-1' })
  assert.equal((await harness.repository.findOrThrow(key.id)).status, 'active')
  harness.refuse('It was revoked')
  const again = { to: Reception, key: 'sk-anything-2' }
  await assert.rejects(harness.keys.replace(key.id, again), /It was revoked/)
  await harness.keys.replace(key.id, again)
})
