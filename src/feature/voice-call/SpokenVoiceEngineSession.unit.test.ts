import assert from 'node:assert/strict'
import test, { beforeEach, describe } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { ICallVoice } from './CallVoices'
import { IRealtimeVoiceEngineSession } from './IRealtimeVoiceEngine'
import { SpokenVoiceEngineSession } from './SpokenVoiceEngineSession'

/** A model that answers in text what the test writes. */
class TextModel {
  cancels = 0
  closes = 0
  write: (delta: string) => void = () => {}
  finish: () => void = () => {}
  onText(listener: (delta: string) => void) {
    this.write = listener
  }
  onResponseDone(listener: () => void) {
    this.finish = listener
  }
  cancelResponse() {
    this.cancels++
  }
  close() {
    this.closes++
  }
  onClose() {}
  onError() {}
}

let model: TextModel
let events: string[]
let asked: { text: string; previousText?: string; signal: AbortSignal }[]
/** What the voice does with each sentence. By default it says it in two chunks. */
let speak: (text: string, attempt: number) => AsyncIterable<Buffer>
let session: SpokenVoiceEngineSession

async function settle() {
  for (let i = 0; i < 20; i++) await tick()
}

beforeEach(() => {
  model = new TextModel()
  events = []
  asked = []
  speak = async function* (text) {
    yield Buffer.from(text.slice(0, 5))
    await tick()
    yield Buffer.from(text.slice(5))
  }
  const voice: ICallVoice = {
    say(text, options) {
      asked.push({ text, ...options })
      return speak(text, asked.filter((request) => request.text === text).length)
    },
  }
  session = new SpokenVoiceEngineSession(model as unknown as IRealtimeVoiceEngineSession, voice)
  session.onAudio((audio) => events.push(Buffer.from(audio, 'base64').toString()))
  session.onResponseDone(() => events.push('done'))
  session.onClose(() => events.push('closed'))
  session.onError((error) => events.push(`error: ${(error as Error).message}`))
})

const FIRST = 'Tenemos cita el martes a las diez.'
const SECOND = '¿Le sirve ese horario, Ana?'

describe('a model that answers in text, with the voice of another provider', () => {
  test('says the sentences in order, and is done when all were said', async () => {
    model.write(`${FIRST} `)
    model.write(SECOND)
    model.finish()
    assert.deepEqual(events, [])
    await settle()
    assert.equal(
      events.join('|'),
      `Tenem|os cita el martes a las diez.|¿Le s|irve ese horario, Ana?|done`,
    )
    assert.deepEqual(
      asked.map(({ text, previousText }) => [text, previousText]),
      [
        [FIRST, undefined],
        [SECOND, FIRST],
      ],
    )
  })

  test('an answer without words, as when it only calls a tool, is done at once', async () => {
    model.finish()
    await settle()
    assert.deepEqual(events, ['done'])
  })

  test('when the caller interrupts, the rest is neither asked for nor heard', async () => {
    speak = async function* () {
      yield Buffer.from('Tenem')
      session.cancelResponse()
      yield Buffer.from('os cita')
    }
    model.write(`${FIRST} ${SECOND} Y algo más que`)
    model.finish()
    await settle()
    assert.deepEqual(events, ['Tenem', 'done'])
    assert.equal(asked.length, 1)
    assert.equal(asked[0].signal.aborted, true)
    assert.equal(model.cancels, 1)

    speak = async function* (text) {
      yield Buffer.from(text)
    }
    model.write('Dígame, la escucho con atención.')
    model.finish()
    await settle()
    assert.deepEqual(events.slice(2), ['Dígame, la escucho con atención.', 'done'])
    assert.equal(asked[1].previousText, undefined)
  })

  test('a sentence that fails is asked for once more', async () => {
    speak = async function* (text, attempt) {
      if (attempt === 1) throw new Error('busy')
      yield Buffer.from(text)
    }
    model.write(FIRST)
    model.finish()
    await settle()
    assert.deepEqual(events, [FIRST, 'done'])
  })

  test('if the voice is lost, the call ends instead of going on in silence', async () => {
    speak = async function* () {
      throw new Error('it is down')
    }
    model.write(`${FIRST} ${SECOND}`)
    model.finish()
    await settle()
    assert.deepEqual(events, ['error: it is down', 'closed', 'done'])
    assert.equal(asked.length, 2)
    assert.equal(model.closes, 1)
  })

  test('a key that does not serve is not tried twice', async () => {
    speak = async function* () {
      throw Object.assign(new Error('no credit'), { status: 402 })
    }
    model.write(`${FIRST} `)
    await settle()
    assert.equal(asked.length, 1)
    assert.deepEqual(events, ['error: no credit', 'closed'])
  })

  test('a sentence cut in the middle is not repeated, and the call goes on', async () => {
    speak = async function* (text) {
      yield Buffer.from(text.slice(0, 5))
      if (text === FIRST) throw new Error('cut')
    }
    model.write(`${FIRST} ${SECOND}`)
    model.finish()
    await settle()
    assert.deepEqual(events, ['Tenem', 'error: cut', '¿Le s', 'done'])
  })

  test('refuses an engine that cannot answer in text', () => {
    class AudioOnly {
      onResponseDone() {}
    }
    assert.throws(
      () =>
        new SpokenVoiceEngineSession(new AudioOnly() as unknown as IRealtimeVoiceEngineSession, {
          async *say() {},
        }),
      /AudioOnly cannot answer in text/,
    )
  })
})
