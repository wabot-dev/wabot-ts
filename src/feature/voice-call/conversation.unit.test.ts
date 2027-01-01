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
async function call(
  t: TestContext,
  turnDetection?: ITurnDetectionConfig,
  silenceSeconds?: number | false,
  { saysWhenTheyFinish = true } = {},
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 })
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
    hangup: (reason?: string) => void done.push(`hang up: ${reason}`),
  } satisfies IVoiceMediaStream
  const engine = {
    appendAudio: () => {},
    submitToolResult: () => void done.push('result'),
    createResponse: (instructions?: string, options?: { tools?: false }) => {
      if (options?.tools !== false) {
        if (instructions)
          assert.match(instructions, /^You are Lola\.\n\n# You already said goodbye/)
        return void done.push(instructions ? 'answer to its goodbye' : 'answer')
      }
      assert.match(instructions!, /^You are Lola\.\n\n# The call ends after this/)
      done.push(/Nobody has said/.test(instructions!) ? 'goodbye to nobody' : 'last words')
    },
    cancelResponse: () => void done.push('cancel'),
    truncate: (unheardMs: number) => void done.push(`unheard ${unheardMs}`),
    sendUserText: (text: string) => void done.push(`told: ${text.slice(0, 20)}`),
    close: () => {},
    onAudio: listen('bot'),
    onSpeechStarted: listen('started'),
    onSpeechStopped: saysWhenTheyFinish ? listen('stopped') : undefined,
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
    instructions: 'You are Lola.',
    callFunction,
    turnDetection,
    silenceSeconds,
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

  test('who starts over its last word has the turn when it ends', async (t) => {
    const { on, line, botSays, did } = await call(t)
    botSays(1000)
    line(NOTHING, 860)
    line(VOICE, 80)
    on.started()
    assert.deepEqual(did(), ['lower'])
    line(VOICE, 15_000) // without a pause, and nobody asks if they are there
    assert.deepEqual(did(), ['clear', 'cancel'])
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
    assert.deepEqual(did(), ['lower', 'clear', 'cancel', 'answer'])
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

  test('a click that stops the bot does not leave the caller in silence', async (t) => {
    const { on, botSays, line, did } = await call(t, { interruptAfterMs: 0 })
    botSays(10_000)
    line(VOICE, 20)
    on.started()
    line(NOTHING, 700)
    on.stopped()
    assert.deepEqual(did(), ['clear', 'cancel', 'unheard 9980', 'answer'])

    // With the bot silent there is nothing to go on with.
    t.mock.timers.tick(1000)
    on.done()
    line(VOICE, 20)
    on.started()
    line(NOTHING, 700)
    on.stopped()
    assert.ok(!did().includes('answer'))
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

type Call = Awaited<ReturnType<typeof call>>
/** The model says something, and it sounds. */
const says = ({ botSays, on, line }: Call, ms = 1000) => {
  botSays(ms)
  on.done()
  line(NOTHING, ms)
}
const uses = async ({ on }: Call, ...names: string[]) => {
  for (const name of names) on.tool({ callId: name, name, arguments: '{}' })
  on.done()
  await settle()
}
/** They speak, and the engine notices. */
const callerSays = ({ line, on }: Call, ms: number) => {
  line(VOICE, 60)
  on.started()
  line(VOICE, ms - 60)
  line(NOTHING, 500)
  on.stopped()
}

test.describe('the end of the call', () => {
  test('the bot is asked for its last words, and hangs up once they are heard', async (t) => {
    const phone = await call(t)
    await uses(phone, 'end_call')
    assert.deepEqual(phone.did(), ['result', 'last words'])
    phone.botSays(3000)
    phone.on.done()
    phone.line(NOTHING, 3500)
    assert.deepEqual(phone.did(), [])
    phone.line(NOTHING, 1000)
    await settle()
    assert.deepEqual(phone.did(), ['hang up: bot-ended'])
  })

  test('first it does what it was doing', async (t) => {
    const phone = await call(t)
    await uses(phone, 'book', 'end_call')
    phone.line(NOTHING, 5000)
    assert.deepEqual(phone.did(), ['result'])
    phone.endTool()
    await settle()
    assert.deepEqual(phone.did(), ['result', 'last words'])
  })

  test('a "bye" over its last words does not cut them, and needs no other goodbye', async (t) => {
    const phone = await call(t)
    await uses(phone, 'end_call')
    phone.botSays(3000)
    phone.on.done()
    phone.line(NOTHING, 500)
    phone.did()
    callerSays(phone, 600)
    assert.deepEqual(phone.did(), ['lower', 'raise', 'answer to its goodbye'])
    await uses(phone, 'end_call')
    assert.deepEqual(phone.did(), ['result'])
    phone.line(NOTHING, 4000)
    await settle()
    assert.deepEqual(phone.did(), ['hang up: bot-ended'])
  })

  test('if they ask something else, the call goes on', async (t) => {
    const phone = await call(t)
    await uses(phone, 'end_call')
    says(phone)
    phone.did()
    callerSays(phone, 700)
    assert.deepEqual(phone.did(), ['answer to its goodbye'])
    says(phone, 2000)
    phone.line(NOTHING, 5000)
    assert.deepEqual(phone.did(), [])
    callerSays(phone, 700) // "thanks, bye": of something else
    await uses(phone, 'end_call')
    assert.deepEqual(phone.did().slice(-3), ['answer', 'result', 'last words'])
  })

  test('who speaks for long stops its last words', async (t) => {
    const phone = await call(t)
    await uses(phone, 'end_call')
    phone.botSays(5000)
    phone.did()
    callerSays(phone, 1200)
    assert.deepEqual(phone.did(), ['lower', 'clear', 'cancel', 'unheard 4000', 'answer'])
  })

  test('in a noisy line it can end too', async (t) => {
    const phone = await call(t)
    for (let i = 0; i < 3; i++) {
      await uses(phone, 'end_call')
      phone.botSays(5000)
      callerSays(phone, 1200)
      assert.equal(phone.did().at(-1), 'answer')
    }
    await uses(phone, 'end_call')
    phone.botSays(3000)
    phone.on.done()
    phone.did()
    phone.line(VOICE, 60)
    phone.on.started()
    phone.line(VOICE, 9000)
    await settle()
    assert.deepEqual(phone.did(), ['lower', 'raise', 'hang up: bot-ended'])
  })

  test('not over the caller', async (t) => {
    const phone = await call(t)
    phone.on.tool({ callId: 'e', name: 'end_call', arguments: '{}' })
    phone.line(VOICE, 60)
    phone.on.started()
    phone.line(VOICE, 1200)
    phone.on.done()
    await settle()
    phone.did()
    phone.line(NOTHING, 600)
    phone.on.stopped()
    assert.deepEqual(phone.did(), ['answer'])
    says(phone)
    phone.line(NOTHING, 5000)
    assert.deepEqual(phone.did(), [])
  })

  test('hangs up although the model cannot say them', async (t) => {
    const phone = await call(t)
    await uses(phone, 'end_call')
    phone.did()
    phone.line(NOTHING, 4500)
    assert.deepEqual(phone.did(), [])
    phone.line(NOTHING, 500)
    await settle()
    phone.line(NOTHING, 2000)
    await settle()
    assert.deepEqual(phone.did(), ['hang up: bot-ended'])
  })
})

test.describe('silence', () => {
  const ASKED = ['told: Nobody has said anyt']
  const GOODBYE = ['goodbye to nobody']

  test('asks if they are still there, says goodbye and hangs up', async (t) => {
    const phone = await call(t)
    says(phone, 5000)
    phone.line(NOTHING, 9_000)
    assert.deepEqual(phone.did(), [], 'since it stopped being heard')
    phone.line(NOTHING, 1500)
    assert.deepEqual(phone.did(), ASKED)
    says(phone)
    phone.line(NOTHING, 9_000)
    assert.deepEqual(phone.did(), [])
    phone.line(NOTHING, 1500)
    assert.deepEqual(phone.did(), GOODBYE)
    says(phone, 2000)
    phone.line(NOTHING, 1500)
    await settle()
    assert.deepEqual(phone.did(), ['hang up: silence'])
    phone.line(NOTHING, 60_000)
    assert.deepEqual(phone.did(), [])
  })

  test('starts again when they speak, also over the goodbye', async (t) => {
    const phone = await call(t)
    const speak = () => {
      callerSays(phone, 600)
      assert.deepEqual(phone.did().slice(-1), ['answer'])
      says(phone)
    }
    phone.line(NOTHING, 10_500)
    assert.deepEqual(phone.did(), ASKED)
    says(phone)
    speak()
    phone.line(NOTHING, 10_500)
    assert.deepEqual(phone.did(), ASKED)
    says(phone)
    phone.line(NOTHING, 10_500)
    assert.deepEqual(phone.did(), GOODBYE)
    phone.botSays(2000)
    phone.on.done()
    phone.line(NOTHING, 500)
    speak()
    phone.line(NOTHING, 5000)
    assert.deepEqual(phone.did(), [])
  })

  test('gives them time when they asked for it, but not forever', async (t) => {
    const phone = await call(t)
    for (let i = 0; i < 13; i++) {
      phone.line(NOTHING, 10_500)
      assert.deepEqual(phone.did(), ASKED)
      await uses(phone, 'wait_for_user')
      assert.deepEqual(phone.did(), ['result'])
    }
    phone.line(NOTHING, 10_500)
    assert.deepEqual(phone.did(), GOODBYE)
  })

  test('a click is not somebody, and what the bot does is not silence', async (t) => {
    const phone = await call(t)
    phone.on.tool({ callId: 't', name: 'search', arguments: '{}' })
    phone.on.done()
    phone.line(NOTHING, 40_000)
    assert.deepEqual(phone.did(), [])
    phone.endTool()
    await settle()
    assert.deepEqual(phone.did(), ['result', 'answer'])
    says(phone)
    phone.line(NOTHING, 5_000)
    phone.line(VOICE, 40)
    phone.on.started()
    phone.line(NOTHING, 4000)
    phone.on.stopped()
    phone.did()
    phone.line(NOTHING, 2000)
    assert.deepEqual(phone.did(), ASKED)
  })

  test('if it had said goodbye, it hangs up without another word', async (t) => {
    const phone = await call(t)
    phone.line(NOTHING, 10_500)
    assert.deepEqual(phone.did(), ASKED)
    await uses(phone, 'end_call')
    phone.line(NOTHING, 1500)
    await settle()
    assert.deepEqual(phone.did(), ['result', 'hang up: bot-ended'])
  })

  test('an engine that does not say when they finish does not hang up on them', async (t) => {
    const { on, line, did } = await call(t, undefined, undefined, { saysWhenTheyFinish: false })
    on.started()
    did()
    line(VOICE, 60_000)
    assert.deepEqual(did(), [])
  })

  test('if the model never answers, the call ends', async (t) => {
    const { on, line, did } = await call(t)
    line(VOICE, 600)
    on.started()
    on.stopped()
    assert.equal(did().at(-1), 'answer')
    line(NOTHING, 19_000)
    assert.deepEqual(did(), [])
    line(NOTHING, 2000)
    assert.deepEqual(did(), ['hang up: failed'])
  })

  test('the app says how long, or never', async (t) => {
    const quick = await call(t, undefined, 5)
    quick.line(NOTHING, 5500)
    assert.deepEqual(quick.did(), ASKED)
    t.mock.timers.reset()
    const never = await call(t, undefined, false)
    never.line(NOTHING, 600_000)
    assert.deepEqual(never.did(), [])
    t.mock.timers.reset()
    await assert.rejects(call(t, undefined, 0), /silenceSeconds must be more than 0/)
    // Before opening the engine, which nobody would close.
    const open = t.mock.fn(async () => assert.fail('opened'))
    const options = { engine: { open }, silenceSeconds: 0 } as any
    await assert.rejects(RealtimeVoiceSession.start(options), /silenceSeconds/)
    assert.equal(open.mock.callCount(), 0)
  })
})
