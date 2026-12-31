import test from 'node:test'
import assert from 'node:assert/strict'
import { ICallVoiceRef, IRealtimeModelRef, MindsetOperator } from '@/feature/mindset'
import { CallVoices } from './CallVoices'
import { VoiceBot } from './VoiceBot'
import { IVoiceCall } from './IIncomingVoiceCall'
import { IVoiceMediaStream, VoiceAudioFormat } from './IVoiceMediaStream'
import {
  IRealtimeVoiceEngine,
  IRealtimeVoiceEngineSession,
  IRealtimeVoiceSessionConfig,
} from './IRealtimeVoiceEngine'
import { RealtimeVoiceEngine } from './RealtimeVoiceEngine'

class FakeMedia implements IVoiceMediaStream {
  format: VoiceAudioFormat = 'g711_ulaw'
  onAudio() {}
  onDtmf() {}
  onClose() {}
  play() {}
  clear() {}
  hangup() {}
}

class FakeSession implements IRealtimeVoiceEngineSession {
  responses: (string | undefined)[] = []
  appendAudio() {}
  submitToolResult() {}
  createResponse(instructions?: string) {
    this.responses.push(instructions)
  }
  cancelResponse() {}
  sendUserText() {}
  close() {}
  onAudio() {}
  onText() {}
  onSpeechStarted() {}
  onResponseDone() {}
  onFunctionCall() {}
  onClose() {}
  onError() {}
}

class FakeEngine implements IRealtimeVoiceEngine {
  session = new FakeSession()
  lastConfig?: IRealtimeVoiceSessionConfig
  async open(config: IRealtimeVoiceSessionConfig): Promise<IRealtimeVoiceEngineSession> {
    this.lastConfig = config
    return this.session
  }
}

const mindsetWith = (realtime: IRealtimeModelRef[]) =>
  ({
    async resolveModels(kind: string) {
      return kind === 'realtime' ? realtime : []
    },
    async systemPrompt() {
      return 'PROMPT'
    },
    async offeredTools() {
      return []
    },
    async callFunction() {
      return ''
    },
  }) as unknown as MindsetOperator

const makeBot = (
  engine: IRealtimeVoiceEngine,
  realtime: IRealtimeModelRef[] = [{ provider: 'fake', model: 'voice-1' }],
) => new VoiceBot(mindsetWith(realtime), engine as unknown as RealtimeVoiceEngine)

const makeCall = (over: Partial<IVoiceCall> = {}): IVoiceCall => ({
  connection: { callId: 'CA1', from: '+1', to: '+2', direction: 'inbound', channelName: 'twilio' },
  media: new FakeMedia(),
  ...over,
})

test.describe('VoiceBot.answer', () => {
  test('the model is the one of models().realtime', async () => {
    const engine = new FakeEngine()
    await makeBot(engine).answer(makeCall())
    assert.equal(engine.lastConfig?.provider, 'fake')
    assert.equal(engine.lastConfig?.model, 'voice-1')
  })

  test('the next model answers if one does not open, and the last error is thrown', async () => {
    const tried: string[] = []
    const engine = new (class extends FakeEngine {
      override async open(config: IRealtimeVoiceSessionConfig) {
        tried.push(config.model)
        if (config.model !== 'good') throw new Error(`no ${config.model}`)
        return super.open(config)
      }
    })()
    await makeBot(engine, [
      { provider: 'fake', model: 'retired' },
      { provider: 'fake', model: 'good' },
      { provider: 'fake', model: 'never' },
    ]).answer(makeCall())
    assert.deepEqual(tried, ['retired', 'good'])

    const bad = makeBot(engine, [
      { provider: 'fake', model: 'bad-1' },
      { provider: 'fake', model: 'bad-2' },
    ])
    await assert.rejects(bad.answer(makeCall()), /no bad-2/)
  })

  test('without a realtime model it says what to add, and opens nothing', async () => {
    const engine = new FakeEngine()
    await assert.rejects(makeBot(engine, []).answer(makeCall()), /no 'realtime' in models\(\)/)
    assert.equal(engine.lastConfig, undefined)
  })

  test('defaults the voice to the one on the call (channel-decorator / intent value)', async () => {
    const engine = new FakeEngine()
    await makeBot(engine).answer(makeCall({ voice: 'marin' }))
    // No answer({ voice }) → the number stays consistent on its configured voice.
    assert.equal(engine.lastConfig?.voice, 'marin')
  })

  test('an explicit answer({ voice }) overrides the call default', async () => {
    const engine = new FakeEngine()
    await makeBot(engine).answer(makeCall({ voice: 'marin' }), { voice: 'verse' })
    assert.equal(engine.lastConfig?.voice, 'verse')
  })

  test('the voice of the mindset is heard whatever the call comes through', async () => {
    const engine = new FakeEngine()
    const bot = makeBot(engine, [{ provider: 'fake', model: 'voice-1', voice: 'cedar' }])
    await bot.answer(makeCall({ voice: 'marin' }))
    assert.equal(engine.lastConfig?.voice, 'cedar')
    await bot.answer(makeCall({ voice: 'marin' }), { voice: 'verse' })
    assert.equal(engine.lastConfig?.voice, 'verse')
  })

  test('with the voice of another provider, the model answers in text', async () => {
    const engine = new FakeEngine()
    const asked: ICallVoiceRef[] = []
    const voices = {
      open: async (ref: ICallVoiceRef, format: string) => {
        asked.push(ref)
        assert.equal(format, 'g711_ulaw')
        return { async *say() {} }
      },
    }
    const voice = { provider: 'elevenlabs', model: 'flash', voice: 'lucia', keyId: 'k1' }
    const models = [{ provider: 'fake', model: 'voice-1', voice }]
    const bot = new VoiceBot(
      mindsetWith(models),
      engine as unknown as RealtimeVoiceEngine,
      voices as unknown as CallVoices,
    )
    await bot.answer(makeCall({ voice: 'marin' }))
    assert.equal(engine.lastConfig?.output, 'text')
    assert.equal(engine.lastConfig?.voice, undefined)
    await bot.answer(makeCall(), { voice: 'mateo' })
    assert.deepEqual(asked, [voice, { ...voice, voice: 'mateo' }])
  })

  test('if that voice does not open, the next model answers and the first is closed', async () => {
    const engine = new FakeEngine()
    let closed = 0
    engine.session.close = () => void closed++
    const voices = { open: () => Promise.reject(new Error('no credit')) }
    const bot = new VoiceBot(
      mindsetWith([
        { provider: 'fake', model: 'voice-1', voice: { model: 'flash', voice: 'lucia' } },
        { provider: 'fake', model: 'voice-1', voice: 'marin' },
      ]),
      engine as unknown as RealtimeVoiceEngine,
      voices as unknown as CallVoices,
    )
    await bot.answer(makeCall())
    assert.deepEqual([engine.lastConfig?.voice, engine.lastConfig?.output], ['marin', undefined])
    assert.equal(closed, 1)
  })

  test('greeting also falls back to the call greeting', async () => {
    const engine = new FakeEngine()
    await makeBot(engine).answer(makeCall({ greeting: 'Saluda', voice: 'marin' }))
    assert.deepEqual(engine.session.responses, ['Saluda'])
  })
})
