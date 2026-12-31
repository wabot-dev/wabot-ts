import test from 'node:test'
import assert from 'node:assert/strict'
import { IMindsetModelRef, MindsetOperator } from '@/feature/mindset'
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

const mindsetWith = (realtime: IMindsetModelRef[]) =>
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
  realtime = [{ provider: 'fake', model: 'voice-1' }],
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

  test('greeting also falls back to the call greeting', async () => {
    const engine = new FakeEngine()
    await makeBot(engine).answer(makeCall({ greeting: 'Saluda', voice: 'marin' }))
    assert.deepEqual(engine.session.responses, ['Saluda'])
  })
})
