import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { IRealtimeVoiceEngineSession, ITurnDetectionConfig } from './IRealtimeVoiceEngine'
import { IVoiceMediaStream } from './IVoiceMediaStream'
import { RealtimeVoiceSession } from './RealtimeVoiceSession'

const PIECE_MS = 20
/** A piece of the line, µ-law: a square wave as loud as `level`, or silence. */
const piece = (level: number) => {
  const samples = Uint8Array.from(
    { length: PIECE_MS * 8 },
    (_, i) => (i % 16 < 8 ? 0x80 : 0) | level,
  )
  return Buffer.from(samples).toString('base64')
}
const VOICE = piece(0x20)
const NOTHING = piece(0x7f)

/** A call with an engine that leaves the interruptions to the session. */
async function call(t: TestContext, turnDetection?: ITurnDetectionConfig) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const done: string[] = []
  const on: Record<string, (value?: any) => void> = {}
  const listen = (name: string) => (listener: (value?: any) => void) => void (on[name] = listener)
  const media = {
    format: 'g711_ulaw',
    onAudio: listen('caller'),
    onDtmf: listen('dtmf'),
    onClose: listen('hangup'),
    play: () => {},
    clear: () => void done.push('clear'),
    duck: (low: boolean) => void done.push(low ? 'lower' : 'raise'),
    hangup: () => {},
  } satisfies IVoiceMediaStream
  const engine = {
    appendAudio: () => {},
    submitToolResult: () => void done.push('result'),
    createResponse: () => void done.push('answer'),
    cancelResponse: () => void done.push('cancel'),
    truncate: (unheardMs: number) => void done.push(`unheard ${unheardMs}`),
    sendUserText: () => {},
    close: () => {},
    onAudio: listen('bot'),
    onSpeechStarted: listen('started'),
    onSpeechStopped: listen('stopped'),
    onResponseDone: listen('done'),
    onFunctionCall: listen('tool'),
    onClose: () => {},
    onError: () => {},
  } satisfies IRealtimeVoiceEngineSession
  let endTool = () => {}
  const callFunction = () => new Promise<string>((resolve) => (endTool = () => resolve('ok')))
  const session = await RealtimeVoiceSession.start({
    media,
    engine: { open: async () => engine },
    connection: { callId: 'c', from: 'a', to: 'b', direction: 'inbound', channelName: 'x' },
    models: [{ provider: 'fake', model: 'm' }],
    instructions: '',
    callFunction,
    turnDetection,
  })
  const line = (audio: string, ms: number) => {
    for (let passed = 0; passed < ms; passed += PIECE_MS) {
      t.mock.timers.tick(PIECE_MS)
      on.caller(audio)
    }
  }
  line(NOTHING, 1000)
  return {
    session,
    on,
    line,
    endTool: () => endTool(),
    botSays: (ms: number) => on.bot(Buffer.alloc(ms * 8, 0xff).toString('base64')),
    /** What the session did since the last time. */
    did: () => done.splice(0),
  }
}
const settle = () => new Promise((resolve) => setImmediate(resolve))

test.describe('interruptions', () => {
  test('a noise lowers the voice of the bot, that goes on', async (t) => {
    const { on, line, botSays, did } = await call(t)
    botSays(10_000)
    line(VOICE, 80)
    on.started()
    assert.deepEqual(did(), ['lower'])
    line(NOTHING, 740)
    on.stopped()
    assert.deepEqual(did(), ['raise'])
    line(NOTHING, 5000)
    assert.deepEqual(did(), [])
  })

  test('the engine still waits for more, and the bot no longer speaks low', async (t) => {
    const { on, line, botSays, did } = await call(t)
    botSays(10_000)
    line(VOICE, 80)
    on.started()
    line(NOTHING, 680)
    assert.deepEqual(did(), ['lower'])
    line(NOTHING, 20)
    assert.deepEqual(did(), ['raise'])
    line(NOTHING, 1000)
    // Now it is the caller, and the engine does not say it again.
    line(VOICE, 20)
    assert.deepEqual(did(), ['lower'])
    line(VOICE, 220)
    assert.deepEqual(did(), [])
    line(VOICE, 20)
    assert.equal(did()[0], 'clear')
    on.stopped()
    assert.deepEqual(did(), ['answer'])
  })

  test('the caller stops it as soon as it is clear that they speak', async (t) => {
    const { on, line, botSays, did } = await call(t)
    botSays(10_000)
    line(VOICE, 160)
    on.started()
    assert.deepEqual(did(), ['lower'])
    line(VOICE, 80)
    assert.deepEqual(did(), [])
    line(VOICE, 20)
    assert.deepEqual(did(), ['clear', 'cancel', 'unheard 9740'])
    line(VOICE, 600)
    line(NOTHING, 700)
    assert.deepEqual(did(), [])
    on.stopped()
    assert.deepEqual(did(), ['answer'])
  })

  test('the pause between two words does not make it wait more', async (t) => {
    const { on, line, botSays, did } = await call(t)
    botSays(10_000)
    line(VOICE, 100)
    on.started()
    line(VOICE, 100)
    line(NOTHING, 400)
    assert.deepEqual(did(), ['lower'])
    line(VOICE, 60)
    assert.equal(did()[0], 'clear')
  })

  test('nobody answers a click', async (t) => {
    const { on, line, did } = await call(t)
    line(VOICE, 60)
    on.started()
    line(NOTHING, 700)
    did()
    on.stopped()
    assert.deepEqual(did(), [])
  })

  test('with a caller who only hesitates, the bot keeps silent', async (t) => {
    const { on, line, did } = await call(t)
    line(VOICE, 400)
    on.started()
    line(NOTHING, 3000)
    on.stopped()
    did()
    on.tool({ callId: 'w', name: 'wait_for_user', arguments: '{}' })
    on.done()
    await settle()
    assert.deepEqual(did(), ['result'], 'and does not ask for another answer')

    line(VOICE, 800)
    on.started()
    line(NOTHING, 300)
    did()
    on.stopped()
    assert.deepEqual(did(), ['answer'])
  })

  test('a short "yes" is answered when the bot has finished', async (t) => {
    const { on, line, botSays, did } = await call(t)
    line(VOICE, 120)
    on.started()
    line(NOTHING, 700)
    did()
    on.stopped()
    assert.deepEqual(did(), ['answer'])

    // And over its last word.
    botSays(300)
    line(VOICE, 120)
    on.started()
    line(NOTHING, 700)
    on.stopped()
    assert.deepEqual(did(), ['lower', 'raise', 'answer'])
  })

  test('a noise does not drop the answer that is being prepared', async (t) => {
    const { on, line, did } = await call(t)
    on.started()
    line(VOICE, 500)
    line(NOTHING, 700)
    on.stopped()
    did()
    line(VOICE, 60)
    on.started()
    line(NOTHING, 700)
    on.stopped()
    assert.deepEqual(did(), ['lower', 'raise'])
  })

  test('the app says how much voice stops the bot', async (t) => {
    const patient = await call(t, { interruptAfterMs: 600 })
    patient.botSays(10_000)
    patient.on.started()
    patient.line(VOICE, 580)
    assert.deepEqual(patient.did(), ['lower'])
    patient.line(VOICE, 40)
    assert.equal(patient.did()[0], 'clear')
    t.mock.timers.reset()

    const quick = await call(t, { interruptAfterMs: 0 })
    quick.botSays(10_000)
    quick.on.started()
    assert.deepEqual(quick.did(), ['clear', 'cancel', 'unheard 10000'])
  })

  test('a tool that ends while the caller speaks waits for them to finish', async (t) => {
    const { on, line, endTool, did } = await call(t)
    on.tool({ callId: 't', name: 'search', arguments: '{}' })
    on.done()
    line(VOICE, 200)
    on.started()
    line(VOICE, 200)
    endTool()
    await settle()
    assert.deepEqual(did(), ['lower', 'clear', 'cancel', 'result'])
    on.stopped()
    assert.deepEqual(did(), ['answer'])
  })

  test('hanging up in doubt leaves nothing pending', async (t) => {
    const { on, botSays, session, did } = await call(t)
    botSays(10_000)
    on.started()
    session.close('test')
    did()
    t.mock.timers.tick(5000)
    assert.deepEqual(did(), [])
  })
})
