import test from 'node:test'
import assert from 'node:assert/strict'
import { Secret } from '@/core/secrets'
import { ProviderKeyRejectedError } from '@/feature/provider-key'
import { IToolSchema } from '@/feature/tool'
import { IRealtimeVoiceSessionConfig } from '@/feature/voice-call'
import { checkOpenaiRealtime } from './checkOpenaiRealtime'
import { IRealtimeSocket } from './IRealtimeSocket'
import {
  OpenaiRealtimeVoiceEngine,
  OpenaiRealtimeVoiceEngineSession,
} from './OpenaiRealtimeVoiceEngine'

process.env.OPENAI_API_KEY ??= 'sk-of-the-app'

class FakeSocket implements IRealtimeSocket {
  sent: string[] = []
  closed = false
  private openLs: (() => void)[] = []
  private msgLs: ((d: string) => void)[] = []
  private closeLs: (() => void)[] = []
  private errLs: ((e: unknown) => void)[] = []

  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
  }
  onOpen(l: () => void) {
    this.openLs.push(l)
  }
  onMessage(l: (d: string) => void) {
    this.msgLs.push(l)
  }
  onClose(l: () => void) {
    this.closeLs.push(l)
  }
  onError(l: (e: unknown) => void) {
    this.errLs.push(l)
  }

  emitOpen() {
    this.openLs.forEach((l) => l())
  }
  emitMessage(obj: unknown) {
    this.msgLs.forEach((l) => l(JSON.stringify(obj)))
  }
  emitClose() {
    this.closeLs.forEach((l) => l())
  }
  emitError(e: unknown) {
    this.errLs.forEach((l) => l(e))
  }
  parsed() {
    return this.sent.map((s) => JSON.parse(s))
  }
  last() {
    return JSON.parse(this.sent[this.sent.length - 1])
  }
}

const tool: IToolSchema = {
  language: 'spanish',
  name: 'get_time',
  description: 'hora de una ciudad',
  parameters: [{ name: 'city', required: true, schema: { type: 'string', description: 'ciudad' } }],
}

const config = (over: Partial<IRealtimeVoiceSessionConfig> = {}): IRealtimeVoiceSessionConfig => ({
  model: 'gpt-realtime-2.1',
  instructions: 'Eres un asistente colombiano',
  tools: [tool],
  audioFormat: 'g711_ulaw',
  voice: 'verse',
  ...over,
})

test.describe('OpenaiRealtimeVoiceEngineSession', () => {
  test('configure() sends the GA session.update with codec, voice, VAD and tools', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    session.configure()

    const msg = socket.last()
    assert.equal(msg.type, 'session.update')
    assert.equal(msg.session.type, 'realtime') // GA shape
    assert.deepEqual(msg.session.output_modalities, ['audio'])
    assert.equal(msg.session.audio.input.format.type, 'audio/pcmu') // g711_ulaw → pcmu
    assert.equal(msg.session.audio.output.format.type, 'audio/pcmu')
    assert.equal(msg.session.audio.output.voice, 'verse')
    assert.equal(msg.session.audio.input.turn_detection.type, 'semantic_vad')
    assert.equal(msg.session.tool_choice, 'auto')
    assert.equal(msg.session.tools.length, 1)
    assert.equal(msg.session.tools[0].name, 'get_time')
    assert.equal(msg.session.tools[0].parameters.required[0], 'city')
  })

  test('tool_choice is none when there are no tools', () => {
    const socket = new FakeSocket()
    new OpenaiRealtimeVoiceEngineSession(socket, config({ tools: [] })).configure()
    assert.equal(socket.last().session.tool_choice, 'none')
  })

  test('the end of the turn is decided by what they say, unless a silence is given', () => {
    const detector = (turnDetection?: IRealtimeVoiceSessionConfig['turnDetection']) => {
      const socket = new FakeSocket()
      new OpenaiRealtimeVoiceEngineSession(socket, config({ turnDetection })).configure()
      const { type, eagerness, silence_duration_ms } =
        socket.last().session.audio.input.turn_detection
      return [type, eagerness ?? silence_duration_ms]
    }
    assert.deepEqual(detector(), ['semantic_vad', undefined])
    assert.deepEqual(detector({ interruptAfterMs: 400 }), ['semantic_vad', undefined])
    assert.deepEqual(detector({ eagerness: 'low' }), ['semantic_vad', 'low'])
    assert.deepEqual(detector({ silenceMs: 500 }), ['server_vad', 500])
    assert.deepEqual(detector({ threshold: 0.7 }), ['server_vad', 700])
  })

  test('turnDetection config overrides the VAD silence/threshold/padding', () => {
    const socket = new FakeSocket()
    new OpenaiRealtimeVoiceEngineSession(
      socket,
      config({ turnDetection: { silenceMs: 1200, threshold: 0.6, prefixPaddingMs: 200 } }),
    ).configure()

    const td = socket.last().session.audio.input.turn_detection
    assert.equal(td.type, 'server_vad')
    assert.equal(td.silence_duration_ms, 1200)
    assert.equal(td.threshold, 0.6)
    assert.equal(td.prefix_padding_ms, 200)
  })

  test('cleans the noise of the microphone only when it is asked to', () => {
    const socket = new FakeSocket()
    new OpenaiRealtimeVoiceEngineSession(
      socket,
      config({ noiseReduction: 'far_field' }),
    ).configure()
    assert.deepEqual(socket.last().session.audio.input.noise_reduction, { type: 'far_field' })
    new OpenaiRealtimeVoiceEngineSession(socket, config()).configure()
    assert.equal('noise_reduction' in socket.last().session.audio.input, false)
  })

  test('forwards model audio deltas (both event names) to onAudio', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const got: string[] = []
    session.onAudio((a) => got.push(a))

    socket.emitMessage({ type: 'response.audio.delta', delta: 'AAA' })
    socket.emitMessage({ type: 'response.output_audio.delta', delta: 'BBB' })

    assert.deepEqual(got, ['AAA', 'BBB'])
  })

  test('OpenAI neither stops at a noise nor answers it: who bridges the call decides', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    session.configure()
    const { interrupt_response, create_response } = socket.last().session.audio.input.turn_detection
    assert.deepEqual([interrupt_response, create_response], [false, false])

    socket.emitMessage({ type: 'input_audio_buffer.committed', item_id: 'u1' })
    assert.equal(socket.last().type, 'response.create', 'with nobody to decide, it answers')

    const sent = socket.sent.length
    let turns = 0
    session.onSpeechStopped(() => turns++)
    socket.emitMessage({ type: 'input_audio_buffer.committed', item_id: 'u2' })
    assert.deepEqual([turns, socket.sent.length], [1, sent])
  })

  test('tells OpenAI how much was heard of each message', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const second = Buffer.alloc(8000).toString('base64') // µ-law
    const says = (item_id: string) =>
      socket.emitMessage({ type: 'response.output_audio.delta', item_id, delta: second })
    says('m1')
    says('m1')
    says('m2')
    const truncated = (unheardMs: number) => {
      const from = socket.sent.length
      session.truncate(unheardMs)
      return socket.sent
        .slice(from)
        .map((raw) => JSON.parse(raw))
        .map(({ type, item_id, content_index, audio_end_ms }) => {
          assert.deepEqual([type, content_index], ['conversation.item.truncate', 0])
          return [item_id, audio_end_ms]
        })
    }
    assert.deepEqual(truncated(1500), [
      ['m2', 0],
      ['m1', 1500],
    ])
    assert.deepEqual(truncated(1500), [], 'once')
    says('m3')
    assert.deepEqual(truncated(400), [['m3', 600]])
  })

  test('without a voice, OpenAI chooses it', () => {
    const socket = new FakeSocket()
    new OpenaiRealtimeVoiceEngineSession(socket, config({ voice: undefined })).configure()
    assert.deepEqual(socket.last().session.audio.output, { format: { type: 'audio/pcmu' } })
  })

  test('answers in text for the voice of another provider', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(
      socket,
      config({ output: 'text', voice: undefined }),
    )
    session.configure()
    const sent = socket.last().session
    assert.deepEqual(sent.output_modalities, ['text'])
    assert.deepEqual(Object.keys(sent.audio), ['input'], 'it still listens')

    const got: string[] = []
    session.onText((delta) => got.push(delta))
    socket.emitMessage({ type: 'response.created' })
    socket.emitMessage({ type: 'response.output_text.delta', delta: 'Hola, ' })
    socket.emitMessage({ type: 'response.output_text.delta', delta: 'Ana.' })
    assert.deepEqual(got, ['Hola, ', 'Ana.'])
  })

  test('separates the messages of one answer, so that they are not read as one word', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config({ output: 'text' }))
    let got = ''
    session.onText((delta) => (got += delta))
    const say = (item_id: string, delta: string) =>
      socket.emitMessage({ type: 'response.output_text.delta', item_id, delta })

    socket.emitMessage({ type: 'response.created' })
    say('a', 'Déjame ')
    say('a', 'ver.')
    say('b', 'Hay cita ')
    say('b', 'a las 9.')
    socket.emitMessage({ type: 'response.done', response: { status: 'completed' } })
    assert.equal(got, 'Déjame ver.\nHay cita a las 9.')

    got = ''
    socket.emitMessage({ type: 'response.created' })
    say('c', 'Listo.')
    assert.equal(got, 'Listo.')
  })

  test('gives nothing more of an answer after it is cancelled', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const got: string[] = []
    session.onAudio((audio) => got.push(audio))
    session.onText((text) => got.push(text))

    socket.emitMessage({ type: 'response.created' })
    session.cancelResponse()
    // They were on their way when the caller interrupted.
    socket.emitMessage({ type: 'response.output_audio.delta', delta: 'late' })
    socket.emitMessage({ type: 'response.output_text.delta', delta: 'late' })
    socket.emitMessage({ type: 'response.done', response: { status: 'cancelled' } })
    socket.emitMessage({ type: 'response.created' })
    socket.emitMessage({ type: 'response.output_audio.delta', delta: 'next' })
    assert.deepEqual(got, ['next'])
  })

  test('fires onSpeechStarted for barge-in', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    let started = 0
    session.onSpeechStarted(() => started++)
    socket.emitMessage({ type: 'input_audio_buffer.speech_started' })
    assert.equal(started, 1)
  })

  test('emits function calls from the model', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const calls: unknown[] = []
    session.onFunctionCall((c) => calls.push(c))

    socket.emitMessage({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'get_time',
      arguments: '{"city":"Bogota"}',
    })

    assert.deepEqual(calls, [{ callId: 'c1', name: 'get_time', arguments: '{"city":"Bogota"}' }])
  })

  test('append/tool-result/response send the right events', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())

    session.appendAudio('zzz')
    session.submitToolResult('c1', 'ok')
    session.createResponse('di hola')
    socket.emitMessage({ type: 'response.created' })
    socket.emitMessage({ type: 'response.done' })
    session.createResponse()

    const msgs = socket.parsed()
    const append = msgs.find((m) => m.type === 'input_audio_buffer.append')
    assert.equal(append.audio, 'zzz')
    const out = msgs.find((m) => m.type === 'conversation.item.create')
    assert.equal(out.item.type, 'function_call_output')
    assert.equal(out.item.call_id, 'c1')
    assert.equal(out.item.output, 'ok')
    const responses = msgs.filter((m) => m.type === 'response.create')
    assert.equal(responses[0].response.instructions, 'di hola')
    assert.deepEqual(responses[1].response, {})
  })

  test('cancelResponse sends response.cancel while a response is active (barge-in)', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    socket.emitMessage({ type: 'response.created' })
    session.cancelResponse()
    assert.equal(socket.last().type, 'response.cancel')
  })

  test('cancelResponse is a no-op when no response is active (avoids response_cancel_not_active)', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    // No response.created yet — nothing to cancel.
    session.cancelResponse()
    assert.equal(socket.sent.length, 0)

    // And once a response completes, a further cancel is again a no-op.
    socket.emitMessage({ type: 'response.created' })
    socket.emitMessage({ type: 'response.done' })
    session.cancelResponse()
    assert.equal(socket.sent.length, 0)
  })

  test('asks for a response only when the one in progress ends', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    socket.emitMessage({ type: 'response.created' })
    session.createResponse('next', { tools: false })
    assert.equal(socket.sent.length, 0)
    socket.emitMessage({ type: 'response.done' })
    const response = { instructions: 'next', tool_choice: 'none' } // it can only speak
    assert.deepEqual(socket.last().response, response)
    socket.emitMessage({ type: 'response.done' })
    assert.equal(socket.sent.length, 1)
  })

  test('asks again for a response OpenAI rejected because another was in progress', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const errors: unknown[] = []
    session.onError((error) => errors.push(error))
    session.createResponse()
    socket.emitMessage({
      type: 'error',
      error: { code: 'conversation_already_has_active_response' },
    })
    assert.equal(socket.sent.length, 1)
    socket.emitMessage({ type: 'response.done' })
    assert.equal(socket.sent.length, 2)
    assert.deepEqual(errors, [])
  })

  test('what they interrupt before it starts is cancelled when it does', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const got: string[] = []
    session.onAudio((audio) => got.push(audio))
    const types = () => socket.parsed().map(({ type }) => type)

    session.createResponse()
    session.cancelResponse()
    assert.deepEqual(types(), ['response.create'])
    session.createResponse('next') // they finished, before OpenAI started the first
    socket.emitMessage({ type: 'response.created' })
    socket.emitMessage({ type: 'response.output_audio.delta', delta: 'not wanted' })
    assert.deepEqual(types(), ['response.create', 'response.cancel'])
    socket.emitMessage({ type: 'response.done', response: { status: 'cancelled' } })
    assert.equal(socket.last().response.instructions, 'next')
    socket.emitMessage({ type: 'response.created' })
    socket.emitMessage({ type: 'response.output_audio.delta', delta: 'heard' })
    assert.deepEqual(got, ['heard'])
    assert.equal(socket.sent.length, 3)
  })

  test('a response that OpenAI refuses does not hold the next one', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const errors: any[] = []
    session.onError((error) => errors.push(error))
    session.createResponse()
    session.cancelResponse()
    session.createResponse('next')
    socket.emitMessage({ type: 'error', error: { code: 'other', event_id: 'another' } })
    assert.equal(socket.sent.length, 1)
    const { event_id } = socket.last()
    socket.emitMessage({ type: 'error', error: { code: 'invalid', event_id } })
    assert.deepEqual(
      errors.map(({ code }) => code),
      ['other', 'invalid'],
    )
    assert.equal(socket.last().response.instructions, 'next')
    socket.emitMessage({ type: 'response.created' })
    assert.equal(socket.sent.length, 2) // that one is not cancelled
  })

  test('two interruptions leave nothing waiting', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    socket.emitMessage({ type: 'response.created' })
    session.cancelResponse()
    session.createResponse()
    session.cancelResponse() // they go on, before the first one ends
    socket.emitMessage({ type: 'response.done' })
    assert.equal(socket.sent.length, 1)
  })

  test('when the caller interrupts, forgets the response that was waiting', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    socket.emitMessage({ type: 'response.created' })
    session.createResponse()
    session.cancelResponse()
    session.cancelResponse()
    socket.emitMessage({ type: 'response.done' })
    assert.equal(socket.sent.length, 1)
    assert.equal(socket.last().type, 'response.cancel')
  })

  test('sendUserText injects a user turn and requests a response', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    session.sendUserText('El usuario presionó 5')

    const msgs = socket.parsed()
    const item = msgs.find((m) => m.type === 'conversation.item.create')
    assert.equal(item.item.role, 'user')
    assert.equal(item.item.content[0].type, 'input_text')
    assert.equal(item.item.content[0].text, 'El usuario presionó 5')
    assert.equal(msgs.at(-1).type, 'response.create')
  })

  test('propagates socket close and error', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    let closed = 0
    let err: unknown
    session.onClose(() => closed++)
    session.onError((e) => (err = e))

    socket.emitError(new Error('boom'))
    socket.emitClose()

    assert.equal(closed, 1)
    assert.equal((err as Error).message, 'boom')
  })

  test('close() closes the socket', () => {
    const socket = new FakeSocket()
    new OpenaiRealtimeVoiceEngineSession(socket, config()).close()
    assert.equal(socket.closed, true)
  })
})

test.describe('OpenaiRealtimeVoiceEngine', () => {
  test('open() sends session.update on connect and resolves on session.updated', async () => {
    const socket = new FakeSocket()
    const engine = new OpenaiRealtimeVoiceEngine()
    ;(engine as unknown as { createSocket: () => IRealtimeSocket }).createSocket = () => socket

    const opening = engine.open(config())
    let resolved = false
    void opening.then(() => (resolved = true))

    socket.emitOpen()
    await new Promise((r) => setImmediate(r))
    // Config was sent, but we must not report ready until OpenAI acks it —
    // otherwise the greeting response renders with the default voice.
    assert.equal(socket.parsed()[0].type, 'session.update')
    assert.equal(resolved, false)

    socket.emitMessage({ type: 'session.updated' })
    const session = await opening
    assert.ok(session)
    assert.equal(resolved, true)
  })

  test('open() asks for the model it is given, with the key of a user if there is one', async () => {
    const asked: string[] = []
    class Engine extends OpenaiRealtimeVoiceEngine {
      protected override createSocket(model: string, apiKey: string) {
        asked.push(`${model} ${apiKey}`)
        const socket = new FakeSocket()
        setImmediate(() => socket.emitMessage({ type: 'session.updated' }))
        return socket
      }
    }
    await new Engine().open(config({ model: 'gpt-realtime-2.1-mini' }))
    await new Engine().open(config({ model: 'gpt-realtime-2.1', apiKey: new Secret('sk-user') }))
    assert.deepEqual(asked, [
      `gpt-realtime-2.1-mini ${process.env.OPENAI_API_KEY}`,
      'gpt-realtime-2.1 sk-user',
    ])
  })

  test('open() fails if OpenAI refuses the session, instead of a call in silence', async () => {
    const failures: [(socket: FakeSocket) => void, RegExp][] = [
      [
        (s) => s.emitMessage({ type: 'error', error: { message: 'The model was shut down' } }),
        /The model was shut down/,
      ],
      [(s) => s.emitClose(), /closed the session/],
      [(s) => s.emitError(new Error('Unexpected server response: 404')), /404/],
    ]
    for (const [happen, expected] of failures) {
      const socket = new FakeSocket()
      const engine = new OpenaiRealtimeVoiceEngine()
      ;(engine as unknown as { createSocket: () => IRealtimeSocket }).createSocket = () => socket
      const opening = engine.open(config())
      socket.emitOpen()
      happen(socket)
      await assert.rejects(opening, expected)
      assert.equal(socket.closed, true)
    }
  })

  test('open() does not wait for ever for a server that never answers', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const socket = new FakeSocket()
    const engine = new OpenaiRealtimeVoiceEngine()
    ;(engine as unknown as { createSocket: () => IRealtimeSocket }).createSocket = () => socket
    const opening = engine.open(config())
    t.mock.timers.tick(5000)
    await assert.rejects(opening, /did not answer in 5 seconds/)
    assert.equal(socket.closed, true)
    socket.emitOpen() // too late: nothing is sent to it
    assert.deepEqual(socket.parsed(), [])
  })

  test('a response that fails is told, with the code of OpenAI', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const errors: any[] = []
    let done = 0
    session.onError((error) => errors.push(error))
    session.onResponseDone(() => done++)
    const error = { type: 'insufficient_quota', code: 'credit_balance_exhausted' }
    socket.emitMessage({
      type: 'response.done',
      response: { status: 'failed', status_details: { type: 'failed', error } },
    })
    socket.emitMessage({ type: 'response.done', response: { status: 'cancelled' } })
    assert.deepEqual(
      errors.map(({ code, type }) => ({ code, type })),
      [error],
    )
    assert.equal(done, 2)
  })

  test('says the tokens of each response', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    const seen: unknown[] = []
    session.onUsage((usage) => seen.push(usage))
    const usage = {
      total_tokens: 120,
      input_tokens: 100,
      output_tokens: 20,
      input_token_details: { cached_tokens: 64, text_tokens: 100, audio_tokens: 0 },
    }
    socket.emitMessage({ type: 'response.done', response: { status: 'completed', usage } })
    socket.emitMessage({ type: 'response.done', response: { status: 'cancelled' } })
    assert.deepEqual(seen, [
      {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 64,
        provider: 'openai',
        model: 'gpt-realtime-2.1',
      },
    ])
  })

  test('response.done fires onResponseDone (ends the greeting window)', () => {
    const socket = new FakeSocket()
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config())
    let done = 0
    session.onResponseDone(() => done++)
    socket.emitMessage({ type: 'response.done' })
    assert.equal(done, 1)
  })
})

test.describe('checkOpenaiRealtime', () => {
  const check = (happen: (socket: FakeSocket) => void) => {
    const socket = new FakeSocket()
    const checking = checkOpenaiRealtime(new Secret('sk-user'), 'gpt-realtime-2.1', socket)
    happen(socket)
    return checking.finally(() => assert.equal(socket.closed, true))
  }
  const refusedBecause = (reason: RegExp) => (error: unknown) => {
    assert.ok(error instanceof ProviderKeyRejectedError, String(error))
    assert.match(error.message, reason)
    return true
  }

  test('accepts the key when OpenAI creates the session, and sends nothing', async () => {
    const socket = new FakeSocket()
    const checking = checkOpenaiRealtime(new Secret('sk-user'), 'gpt-realtime-2.1', socket)
    socket.emitOpen()
    socket.emitMessage({ type: 'session.created' })
    await checking
    assert.deepEqual([socket.sent, socket.closed], [[], true])
  })

  test('says why the key does not serve', async () => {
    const event = (code: string) => (s: FakeSocket) =>
      s.emitMessage({ type: 'error', error: { code } })
    await assert.rejects(check(event('invalid_api_key')), refusedBecause(/does not accept the key/))
    await assert.rejects(check(event('insufficient_quota')), refusedBecause(/no credit left/))
    await assert.rejects(check(event('model_not_found')), refusedBecause(/gpt-realtime-2.1/))
    const status = (status: number) => (s: FakeSocket) =>
      s.emitError(Object.assign(new Error('Unexpected server response'), { status }))
    await assert.rejects(check(status(401)), refusedBecause(/does not accept the key/))
    await assert.rejects(check(status(404)), refusedBecause(/gpt-realtime-2.1/))
  })

  test('does not blame the key when OpenAI is down', async () => {
    for (const happen of [
      (s: FakeSocket) => s.emitClose(),
      (s: FakeSocket) => s.emitError(new Error('ECONNREFUSED')),
    ]) {
      await assert.rejects(check(happen), (error) => !(error instanceof ProviderKeyRejectedError))
    }
  })
})
