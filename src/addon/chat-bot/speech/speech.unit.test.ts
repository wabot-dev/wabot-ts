import assert from 'node:assert/strict'
import test, { after, afterEach, beforeEach, describe } from 'node:test'
import { Secret } from '@/core/secrets'
import { ISpeechStreamReq } from '@/feature/chat-bot'
import { ProviderKeyRejectedError } from '@/feature/provider-key'
import { elevenLabsKey } from '../../provider-key/elevenLabsKey'
import { ElevenLabsSpeechSynthesizer } from './ElevenLabsSpeechSynthesizer'
import { SpeechServer } from './SpeechServer'

let requests: { method: string; url: string; headers: Headers; body: any }[] = []
let answer: (url: string) => Response
const realFetch = globalThis.fetch
const appKey = process.env.ELEVENLABS_API_KEY
globalThis.fetch = async (input, init) => {
  const { method, url, headers, body } = new Request(input, init)
  requests.push({ method, url, headers, body: body && JSON.parse(String(init?.body)) })
  return answer(url)
}
beforeEach(() => {
  requests = []
  process.env.ELEVENLABS_API_KEY = 'of-the-app'
})
afterEach(() => delete process.env.ELEVENLABS_API_KEY)
after(() => {
  globalThis.fetch = realFetch
  if (appKey !== undefined) process.env.ELEVENLABS_API_KEY = appKey
})

const sentence: ISpeechStreamReq = {
  model: 'm1',
  voice: 'v/1',
  text: 'Hola, Ana.',
  previousText: 'Un momento.',
  audioFormat: 'g711_ulaw',
}
const audio = (pieces: number[][], headers = {}) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const piece of pieces) controller.enqueue(new Uint8Array(piece))
        controller.close()
      },
    }),
    { headers },
  )
async function all(stream: AsyncIterable<Buffer>): Promise<number[]> {
  const bytes: number[] = []
  for await (const chunk of stream) bytes.push(...chunk)
  return bytes
}

describe('ElevenLabs', () => {
  const elevenLabs = new ElevenLabsSpeechSynthesizer()

  test('gives a call the audio it takes, without converting it', async () => {
    answer = () => audio([[1, 2], [3]])
    assert.deepEqual(await all(elevenLabs.stream(sentence)), [1, 2, 3])
    assert.deepEqual(await all(elevenLabs.stream({ ...sentence, audioFormat: 'pcm16' })), [1, 2, 3])
    const base = 'https://api.elevenlabs.io/v1/text-to-speech/v%2F1/stream?output_format='
    assert.deepEqual(
      requests.map(({ url }) => url),
      [`${base}ulaw_8000`, `${base}pcm_24000`],
    )
    assert.deepEqual(requests[0].body, {
      text: 'Hola, Ana.',
      model_id: 'm1',
      previous_text: 'Un momento.',
    })
    assert.equal(requests[0].headers.get('xi-api-key'), 'of-the-app')
  })

  test('says a voice note, and needs to know with which voice', async () => {
    answer = () => audio([[9]])
    const note = await elevenLabs.synthesize({
      model: 'm1',
      voice: 'v1',
      text: 'Hola',
      apiKey: new Secret('of-ana'),
    })
    assert.deepEqual(note, { audio: Buffer.from([9]), format: 'mp3', mimeType: 'audio/mpeg' })
    assert.equal(requests[0].headers.get('xi-api-key'), 'of-ana')
    await assert.rejects(elevenLabs.synthesize({ model: 'm1', text: 'Hola' }), /needs a 'voice'/)
  })

  test('without a key it says which one is missing', async () => {
    delete process.env.ELEVENLABS_API_KEY
    await assert.rejects(all(elevenLabs.stream(sentence)), /ELEVENLABS_API_KEY is not set/)
    assert.equal(requests.length, 0)
  })

  test('lists all the voices of the account', async () => {
    answer = (url) =>
      url.includes('next_page_token=p2')
        ? Response.json({ voices: [{ voice_id: 'v2' }], has_more: false, next_page_token: 'p3' })
        : Response.json({
            voices: [
              {
                voice_id: 'v1',
                name: 'Lucía',
                description: 'Cálida',
                labels: { language: 'es' },
                verified_languages: [{ language: 'es' }, { language: 'en' }],
                preview_url: 'https://audio.test/v1.mp3',
              },
            ],
            has_more: true,
            next_page_token: 'p2',
          })
    assert.deepEqual(await elevenLabs.voices(), [
      {
        voice: 'v1',
        name: 'Lucía',
        description: 'Cálida',
        languages: ['es', 'en'],
        previewUrl: 'https://audio.test/v1.mp3',
      },
      { voice: 'v2', name: 'v2' },
    ])
  })

  const refuse = (status: number, detail: object) => () => Response.json({ detail }, { status })
  const key = new Secret('of-ana')

  test('a key is proved by listing the voices and saying a word', async () => {
    answer = (url) =>
      url.includes('/v2/voices')
        ? Response.json({ voices: [{ voice_id: 'v1' }], has_more: false })
        : audio([[1]])
    await elevenLabsKey().verify(key)
    assert.equal(requests.length, 1)
    await elevenLabsKey({ model: 'm1' }).verify(key)
    assert.equal(requests.length, 3)
    assert.equal(requests[2].body.model_id, 'm1')
    for (const { headers } of requests) assert.equal(headers.get('xi-api-key'), 'of-ana')
  })

  test('a key that does not serve is refused, saying why', async () => {
    const cases: [() => Response, RegExp][] = [
      [refuse(401, { type: 'authentication_error', code: 'invalid_api_key' }), /wrong, or was/],
      [refuse(402, { type: 'payment_required', code: 'insufficient_credits' }), /no credit left/],
      [refuse(401, { status: 'quota_exceeded', message: 'x' }), /no credit left/],
      [refuse(403, { type: 'authorization_error' }), /no permission/],
      [refuse(401, { status: 'missing_permissions' }), /no permission/],
      [() => Response.json({ voices: [], has_more: false }), /has no voices/],
    ]
    for (const [response, reason] of cases) {
      answer = response
      await assert.rejects(elevenLabsKey().verify(key), (error: any) => {
        assert.ok(error instanceof ProviderKeyRejectedError)
        assert.match(error.message, reason)
        return true
      })
    }
    answer = refuse(503, { message: 'maintenance' })
    await assert.rejects(elevenLabsKey().verify(key), (error: any) => {
      assert.ok(!(error instanceof ProviderKeyRejectedError))
      assert.match(error.message, /ElevenLabs: maintenance/)
      return true
    })
  })
})

describe('a server with the speech API of OpenAI', () => {
  class Kokoro extends SpeechServer {
    constructor(apiKey?: string) {
      super({ url: 'http://voices.test:8880/v1/', apiKey })
    }
  }

  test('its audio goes as it is to a page, and is converted for a phone', async () => {
    const silence = Array.from({ length: 600 }, () => 0)
    answer = () => audio([silence.slice(0, 7), silence.slice(7)])
    const page = await all(new Kokoro().stream({ ...sentence, audioFormat: 'pcm16' }))
    assert.deepEqual(page, silence)
    const phone = await all(new Kokoro('secret').stream(sentence))
    assert.deepEqual(
      phone,
      Array.from({ length: 100 }, () => 0xff),
    )

    const [first, second] = requests
    assert.equal(first.url, 'http://voices.test:8880/v1/audio/speech')
    assert.deepEqual(first.body, {
      model: 'm1',
      voice: 'v/1',
      input: 'Hola, Ana.',
      response_format: 'pcm',
      stream_format: 'audio',
    })
    assert.equal(first.headers.get('authorization'), null)
    assert.equal(second.headers.get('authorization'), 'Bearer secret')
  })

  test('refuses audio that would sound wrong', async () => {
    answer = () => audio([[0, 0]], { 'x-audio-sample-rate': '48000', 'x-audio-channels': '2' })
    await assert.rejects(all(new Kokoro().stream(sentence)), /48000 Hz with 2 channel/)
  })

  test('lists its voices, as Kokoro-FastAPI and vLLM-Omni give them', async () => {
    answer = () => Response.json({ voices: [{ id: 'ef_dora', name: 'Dora' }, 'vivian'] })
    assert.deepEqual(await new Kokoro().voices(), [
      { voice: 'ef_dora', name: 'Dora' },
      { voice: 'vivian', name: 'vivian' },
    ])
    assert.equal(requests[0].url, 'http://voices.test:8880/v1/audio/voices')
  })

  test('says a voice note, and what the server answers when it refuses it', async () => {
    answer = () => audio([[7]])
    const note = await new Kokoro().synthesize({ model: 'kokoro', text: 'Hola' })
    assert.deepEqual([note.format, note.mimeType, [...note.audio]], ['mp3', 'audio/mpeg', [7]])
    answer = () => Response.json({ error: { message: 'no such voice' } }, { status: 400 })
    await assert.rejects(
      new Kokoro().synthesize({ model: 'kokoro', text: 'Hola' }),
      /Kokoro: no such voice/,
    )
  })
})
