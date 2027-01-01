import assert from 'node:assert/strict'
import test, { beforeEach, describe, mock } from 'node:test'
import { container } from '@/core/injection'
import { Secret } from '@/core/secrets'
import {
  AudioAdapterRegistry,
  IAudioSpeechSynthesizer,
  ISpeechStreamReq,
  UnionAudioSpeechSynthesizer,
  Voices,
} from '@/feature/chat-bot'
import { ProviderKeyring } from '@/feature/provider-key/ProviderKeyring'
import { CallVoices } from './CallVoices'

let asked: ISpeechStreamReq[]
let speak: (req: ISpeechStreamReq) => AsyncIterable<Buffer>
let registry: AudioAdapterRegistry
let voices: CallVoices

const ref = { provider: 'fake', model: 'm1', voice: 'lola' }
const adapter: IAudioSpeechSynthesizer = {
  acceptsApiKey: true,
  synthesize: () => Promise.reject(new Error('not used')),
  stream(req) {
    asked.push(req)
    return speak(req)
  },
  voices: async ({ apiKey }) => [
    { voice: 'lola', name: `Lola of ${apiKey?.reveal() ?? 'the app'}` },
  ],
}

beforeEach(() => {
  asked = []
  speak = async function* () {
    yield Buffer.from([1, 2])
  }
  registry = new AudioAdapterRegistry()
  registry.registerSynthesizer('fake', adapter)
  voices = new CallVoices(new UnionAudioSpeechSynthesizer(registry))
})

async function chunks(audio: AsyncIterable<Buffer>): Promise<Buffer[]> {
  const all: Buffer[] = []
  for await (const chunk of audio) all.push(chunk)
  return all
}
const signal = new AbortController().signal

describe('the voice of another provider for a call', () => {
  test('is tried before answering, and what it says then is not played', async () => {
    const voice = await voices.open(ref, 'pcm16')
    assert.equal(asked.length, 1)
    assert.equal(asked[0].signal?.aborted, true, 'the rest of the word is not needed')

    await chunks(voice.say('Hola, Ana.', { previousText: 'Un momento.', signal }))
    const { signal: _signal, ...req } = asked[1]
    assert.deepEqual(req, {
      model: 'm1',
      voice: 'lola',
      text: 'Hola, Ana.',
      previousText: 'Un momento.',
      audioFormat: 'pcm16',
      apiKey: undefined,
    })
  })

  test('does not open if the voice fails or gives nothing, so the next model answers', async () => {
    speak = async function* () {
      throw new Error('there is no such voice')
    }
    await assert.rejects(voices.open(ref, 'g711_ulaw'), /there is no such voice/)
    speak = async function* () {}
    await assert.rejects(voices.open(ref, 'g711_ulaw'), /gave no audio/)
  })

  test('does not open with who only writes files', async () => {
    registry.registerSynthesizer('files', { synthesize: adapter.synthesize })
    await assert.rejects(
      voices.open({ ...ref, provider: 'files' }, 'g711_ulaw'),
      /has no voice for calls/,
    )
    await assert.rejects(
      voices.open({ ...ref, provider: 'other' }, 'g711_ulaw'),
      /for provider 'other'/,
    )
  })

  test('gives the audio in short chunks that never cut a sample', async () => {
    const audio = Buffer.from(Array.from({ length: 50_004 }, (_, i) => i % 251))
    speak = async function* () {
      yield audio.subarray(0, 1)
      yield audio.subarray(1, 4)
      yield audio.subarray(4)
    }
    const cases = [
      ['pcm16', [4, 24_000, 24_000, 2000]],
      ['g711_ulaw', [1, 3, ...Array.from({ length: 12 }, () => 4000), 2000]],
    ] as const
    for (const [format, lengths] of cases) {
      const voice = await voices.open(ref, format)
      const said = await chunks(voice.say('Hola.', { signal }))
      assert.deepEqual(
        said.map((chunk) => chunk.length),
        lengths,
      )
      assert.deepEqual(Buffer.concat(said), audio)
    }
  })

  test('one that does not start, or stops halfway, is not waited for', async (t) => {
    const voice = await voices.open(ref, 'pcm16')
    t.mock.timers.enable({ apis: ['setTimeout'] })
    for (const before of [[], [Buffer.from([1, 2])]]) {
      speak = async function* (req) {
        yield* before
        await new Promise((_, reject) =>
          req.signal!.addEventListener('abort', () => reject(req.signal!.reason)),
        )
      }
      const said = chunks(voice.say('Hola.', { signal }))
      const refused = assert.rejects(said, /gave no audio for 5 seconds/)
      await new Promise((resolve) => setImmediate(resolve))
      t.mock.timers.tick(5000)
      await refused
    }
  })

  test('uses the key of the user, and says when it stops serving', async () => {
    const report = mock.fn(async () => {})
    const keyring = {
      use: async (given: object, run: Function) => {
        assert.deepEqual(given, { keyId: 'k1', provider: 'fake' })
        return run({ provider: 'fake', apiKey: new Secret('of-ana'), report })
      },
    }
    container.registerInstance(ProviderKeyring, keyring as unknown as ProviderKeyring)

    const voice = await voices.open({ ...ref, keyId: 'k1' }, 'pcm16')
    assert.equal(asked[0].apiKey?.reveal(), 'of-ana')
    speak = async function* () {
      throw Object.assign(new Error('no credit'), { status: 402 })
    }
    await assert.rejects(chunks(voice.say('Hola.', { signal })), /no credit/)
    assert.equal(report.mock.callCount(), 1)
    await assert.rejects(chunks(voice.say('Hola.', { signal: AbortSignal.abort() })))
    assert.equal(report.mock.callCount(), 1, 'an interruption is not a problem of the key')

    const list = new Voices(new UnionAudioSpeechSynthesizer(registry))
    assert.deepEqual(await list.list({ provider: 'fake', keyId: 'k1' }), [
      { voice: 'lola', name: 'Lola of of-ana' },
    ])
    assert.equal((await list.list({ provider: 'fake' }))[0].name, 'Lola of the app')
  })
})
