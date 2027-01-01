import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { AddressInfo } from 'node:net'
import test from 'node:test'
import { WebSocket } from 'ws'

import { telegramChannel } from '@/addon/chat-controller/telegram'
import { InMemoryIdempotency } from '@/addon/idempotency/InMemoryIdempotency'
import { twilioVoiceChannel } from '@/addon/voice-call/twilio'
import { Auth } from '@/core/auth'
import { description } from '@/core/description'
import { Idempotency } from '@/core/idempotency'
import { container } from '@/core/injection'
import { chatController } from '@/feature/chat-controller'
import {
  connectable,
  ConnectedChannel,
  ConnectedChannelRepository,
  CurrentChannel,
} from '@/feature/connected-channel'
import { HttpServerProvider } from '@/feature/http'
import { type IMindset, type IMindsetDescription, mindset } from '@/feature/mindset'
import { tools } from '@/feature/tool'
import {
  CurrentCall,
  type IRealtimeFunctionCall,
  type IRealtimeVoiceEngine,
  type IRealtimeVoiceSessionConfig,
  type IVoiceCall,
  realtimeVoiceEngine,
  type RealtimeVoiceSession,
  runRealtimeVoiceEngines,
  runVoiceControllers,
  stopVoiceControllers,
  VoiceBot,
  voiceBot,
  voiceController,
} from '@/feature/voice-call'
import { useMemoryRepositories, waitUntil } from '@/testing'
import { webVoice } from './@webVoice'
import { WebVoiceCalls } from './WebVoiceCalls'
import { webVoiceChannelName } from './webVoiceChannelName'
import { WebVoiceConfig } from './WebVoiceConfig'

useMemoryRepositories()

class FakeSession {
  heard: string[] = []
  results: string[] = []
  lastWords = 0
  closed = false
  audio = (_: string) => {}
  speech = () => {}
  done = () => {}
  call = (_: IRealtimeFunctionCall) => {}
  appendAudio(audio: string) {
    this.heard.push(audio)
  }
  submitToolResult(_id: string, output: string) {
    this.results.push(output)
  }
  createResponse(_?: string, options?: { tools?: false }) {
    if (options?.tools === false) this.lastWords++
  }
  cancelResponse() {}
  sendUserText() {}
  close() {
    this.closed = true
  }
  onAudio(listener: (audio: string) => void) {
    this.audio = listener
  }
  onSpeechStarted(listener: () => void) {
    this.speech = listener
  }
  onResponseDone(listener: () => void) {
    this.done = listener
  }
  onFunctionCall(listener: (call: IRealtimeFunctionCall) => void) {
    this.call = listener
  }
  onClose() {}
  onError() {}
}

const sessions: { config: IRealtimeVoiceSessionConfig; session: FakeSession }[] = []
let engineFails = false

@realtimeVoiceEngine({ provider: 'web-fake' })
class FakeEngine implements IRealtimeVoiceEngine {
  async open(config: IRealtimeVoiceSessionConfig) {
    if (engineFails) throw new Error('no engine')
    const session = new FakeSession()
    sessions.push({ config, session })
    return session
  }
}

@tools()
class WhoTools {
  constructor(
    private auth: Auth<{ userId: string }>,
    private call: CurrentCall,
  ) {}
  @description('Who is calling')
  async whoCalls() {
    const { from, metadata } = this.call.require()
    return { user: this.auth.require().userId, from, metadata }
  }
}

@mindset({ tools: [WhoTools] })
class WebBot implements IMindset {
  constructor(private call: CurrentCall) {}
  async describe(): Promise<IMindsetDescription> {
    return {
      identity: { name: 'Ana', language: 'english' },
      context: `Talking to ${this.call.connection?.from}`,
      skills: '',
      limits: '',
      workflow: '',
    }
  }
  async models() {
    return { realtime: [{ provider: 'web-fake', model: 'web-1' }] }
  }
}

const answered: { call: IVoiceCall; session?: RealtimeVoiceSession }[] = []

@voiceController()
class WebController {
  constructor(@voiceBot(WebBot) private bot: VoiceBot) {}

  @webVoice({ voice: 'marin' })
  async onCall(call: IVoiceCall) {
    const entry: (typeof answered)[number] = { call }
    answered.push(entry)
    entry.session = await this.bot.answer(call)
  }

  @webVoice({ path: '/voice/other' })
  async onOther(call: IVoiceCall) {
    answered.push({ call })
  }
}

@mindset()
class LineBot implements IMindset {
  constructor(private current: CurrentChannel) {}
  async describe(): Promise<IMindsetDescription> {
    const { name, metadata } = this.current.require()
    const identity = { name, language: 'english' }
    return { identity, context: `Of ${metadata.teamId}`, skills: '', limits: '', workflow: '' }
  }
  async models() {
    return { realtime: [{ provider: 'web-fake', model: 'web-1' }] }
  }
}

@voiceController()
class LineController {
  constructor(@voiceBot(LineBot) private bot: VoiceBot) {}

  @connectable({ name: 'web-line', channels: [twilioVoiceChannel()], maxSeconds: 120 })
  @webVoice({ path: '/voice/line' })
  async onCall(call: IVoiceCall) {
    answered.push({ call, session: await this.bot.answer(call) })
  }

  @connectable({ name: 'only-phone', channels: [twilioVoiceChannel()] })
  async onPhone() {}
}

@chatController()
class ChatLineController {
  @connectable({ name: 'web-chat', channels: [telegramChannel()] })
  async onMessage() {}
}

test.describe('WebVoiceChannel', () => {
  const provider = container.resolve(HttpServerProvider)
  const before = { key: process.env.WABOT_SECRETS_KEY, url: process.env.WABOT_PUBLIC_URL }
  let calls: WebVoiceCalls
  let channels: ReturnType<typeof runVoiceControllers>
  let origin: string

  test.before(async () => {
    process.env.WABOT_SECRETS_KEY = randomBytes(32).toString('base64')
    container.registerInstance(Idempotency, new InMemoryIdempotency())
    provider.deferListen() // listen on a port of our own
    runRealtimeVoiceEngines([FakeEngine])
    channels = runVoiceControllers([WebController, LineController])
    const server = provider.getHttpServer().listen(0)
    await once(server, 'listening')
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    process.env.WABOT_PUBLIC_URL = origin
    calls = container.resolve(WebVoiceCalls)
  })
  test.after(() => {
    provider.getHttpServer().closeAllConnections()
    provider.getHttpServer().close()
    for (const [name, value] of [
      ['WABOT_SECRETS_KEY', before.key],
      ['WABOT_PUBLIC_URL', before.url],
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  test.beforeEach(() => {
    sessions.length = 0
    answered.length = 0
    engineFails = false
  })

  const path = '/voice/web'
  const create = (options: Partial<Parameters<WebVoiceCalls['create']>[0]> = {}) =>
    calls.create({ caller: 'user-1', path, ...options })

  /** A page that connects, and what it gets. */
  async function connect(url: string) {
    const ws = new WebSocket(url)
    const messages: any[] = []
    const audio: Buffer[] = []
    ws.on('message', (data, isBinary) => {
      if (isBinary) audio.push(data as Buffer)
      else messages.push(JSON.parse(data.toString()))
    })
    const closed = once(ws, 'close').then(([code, reason]) => ({ code, reason: String(reason) }))
    await once(ws, 'open')
    return { ws, messages, audio, closed }
  }

  const until = (condition: () => boolean) => waitUntil(async () => condition(), 2000, 5)

  test('the page talks with the bot, both ways', async () => {
    const { url } = await create()
    assert.ok(url.startsWith(origin.replace('http', 'ws') + '/voice/web?call='))
    const page = await connect(url)
    page.ws.send(Buffer.from([1, 0, 2, 0])) // before the engine is ready
    await until(() => sessions.length === 1 && sessions[0].session.heard.length === 1)
    page.ws.send(Buffer.from([3, 0]))
    const { config, session } = sessions[0]
    await until(() => session.heard.length === 2)
    assert.deepEqual(page.messages, [{ type: 'ready' }])
    assert.equal(config.audioFormat, 'pcm16')
    assert.equal(config.noiseReduction, 'far_field')
    assert.equal(config.voice, 'marin')
    assert.deepEqual(
      session.heard.map((audio) => [...Buffer.from(audio, 'base64')]),
      [
        [1, 0, 2, 0],
        [3, 0],
      ],
    )

    session.audio(Buffer.from([9, 0, 8, 0]).toString('base64'))
    await until(() => page.audio.length === 1)
    assert.deepEqual([...page.audio[0]], [9, 0, 8, 0])
    session.speech()
    await until(() => page.messages.length === 2)
    assert.deepEqual(page.messages[1], { type: 'clear' })

    page.ws.close(1000)
    await until(() => session.closed)
  })

  test('the mindset and its tools know who is calling', async () => {
    const auth = { userId: 'u-7' }
    const { url, callId } = await create({ caller: 'ana', auth, metadata: { plan: 'pro' } })
    const page = await connect(url)
    await until(() => sessions.length === 1)
    const { config, session } = sessions[0]
    assert.match(config.instructions, /Talking to ana/)
    session.call({ callId: 'c1', name: 'whoCalls', arguments: '{}' })
    await until(() => session.results.length === 1)
    assert.deepEqual(JSON.parse(session.results[0]), {
      user: 'u-7',
      from: 'ana',
      metadata: { plan: 'pro' },
    })
    assert.equal(answered[0].call.connection.callId, callId)
    page.ws.terminate()
  })

  test('without auth, tools that need it get nobody', async () => {
    const page = await connect((await create()).url)
    await until(() => sessions.length === 1)
    const { session } = sessions[0]
    session.call({ callId: 'c1', name: 'whoCalls', arguments: '{}' })
    await until(() => session.results.length === 1)
    assert.match(session.results[0], /Unauthorized/)
    page.ws.terminate()
  })

  test('the page cannot read the link', async () => {
    const { url } = await create({ caller: 'secret-caller', metadata: { note: 'private' } })
    const sealed = new URL(url).searchParams.get('call')!
    const texts = sealed.split('.').map((part) => Buffer.from(part, 'base64url').toString())
    for (const text of [url, ...texts]) assert.doesNotMatch(text, /secret-caller|private/)
  })

  test('a link works once, in its channel, before it expires', async () => {
    const { url } = await create()
    const first = await connect(url)
    await until(() => sessions.length === 1)
    assert.deepEqual(await (await connect(url)).closed, { code: 4401, reason: 'LINK_USED' })
    first.ws.terminate()

    const elsewhere = (await create()).url.replace('/voice/web', '/voice/other')
    const expired = await create({ ttlSeconds: 0.001 })
    await new Promise((resolve) => setTimeout(resolve, 5))
    for (const [link, reason] of [
      [elsewhere, 'LINK_INVALID'],
      [url.slice(0, -4) + 'AAAA', 'LINK_INVALID'],
      [url.split('?')[0], 'LINK_INVALID'],
      [expired.url, 'LINK_EXPIRED'],
    ]) {
      assert.deepEqual(await (await connect(link)).closed, { code: 4401, reason })
    }
    assert.equal(sessions.length, 1)
  })

  test('of two pages that use a link at the same time, one gets in', async () => {
    const { url } = await create()
    const pages = await Promise.all([connect(url), connect(url), connect(url)])
    await until(() => pages.filter((page) => page.ws.readyState === WebSocket.CLOSED).length === 2)
    await until(() => sessions.length === 1)
    for (const page of pages) page.ws.terminate()
  })

  test('hangs up when its time is over, and closes the engine', async () => {
    const page = await connect((await create({ maxSeconds: 0.1 })).url)
    assert.deepEqual(await page.closed, { code: 1000, reason: 'time-limit' })
    assert.equal(sessions[0].session.closed, true)
  })

  test('tells the page when the bot cannot answer', async () => {
    engineFails = true
    const page = await connect((await create()).url)
    assert.deepEqual(await page.closed, { code: 1000, reason: 'failed' })
  })

  test('lets the goodbye be heard before hanging up', async () => {
    const page = await connect((await create()).url)
    await until(() => sessions.length === 1)
    const { session } = sessions[0]
    session.call({ callId: 'c1', name: 'end_call', arguments: '{}' })
    session.done()
    await until(() => session.lastWords > 0)
    session.done()
    await until(() => page.messages.some((m) => m.type === 'drain'))
    assert.equal(page.ws.readyState, WebSocket.OPEN)
    const { id } = page.messages.find((m) => m.type === 'drain')
    page.ws.send(JSON.stringify({ type: 'drained', id }))
    assert.deepEqual(await page.closed, { code: 1000, reason: 'bot-ended' })
  })

  test('a link is not worth more audio than its time', async () => {
    const page = await connect((await create()).url)
    await until(() => sessions.length === 1)
    for (let sent = 0; sent < 12; sent++) page.ws.send(Buffer.alloc(48_000))
    assert.equal((await page.closed).reason, 'failed')
    assert.ok(sessions[0].session.heard.length <= 11)
  })

  test('ignores what makes no sense', async () => {
    const page = await connect((await create()).url)
    await until(() => sessions.length === 1)
    for (const data of ['', 'null', '{', '{"type":"drained"}', '{"type":"x"}']) page.ws.send(data)
    page.ws.send(Buffer.from([1])) // half a sample
    page.ws.send(Buffer.from([5, 0]))
    await until(() => sessions[0].session.heard.length === 1)
    page.ws.terminate()
  })

  test('serves the audio processor, to pages on other sites too', async () => {
    const response = await fetch(`${origin}/voice/web/worklet.js`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type')!, /text\/javascript/)
    assert.equal(response.headers.get('access-control-allow-origin'), '*')
    assert.match(await response.text(), /registerProcessor\('wabot-voice-call'/)
  })

  test('says what is wrong with the options', async () => {
    await assert.rejects(calls.create({ caller: 'u' }), /which @webVoice answers.*\/voice\/other/)
    await assert.rejects(create({ path: '/nope' }), /No @webVoice has the path \/nope/)
    await assert.rejects(create({ caller: '' }), /caller is required/)
    await assert.rejects(create({ maxSeconds: 0 }), /maxSeconds/)
    await assert.rejects(create({ metadata: { big: 'x'.repeat(9000) } }), /do not fit in a link/)
    assert.throws(() => new WebVoiceConfig({ path: 'voice' }), /must be like \/voice\/web/)
  })

  test('a page talks with the bot of a number that a user connected', async () => {
    const repository = container.resolve(ConnectedChannelRepository)
    const connected = async (to: string, kind = 'twilio') => {
      const channel = new ConnectedChannel({
        to,
        kind,
        name: 'Sales',
        key: randomUUID(),
        externalId: randomUUID(),
        label: '+15550000001',
        config: {},
        secrets: {},
        webhookSecret: '',
        status: 'paused', // to try it before it answers anybody
        metadata: { teamId: 't-1', plan: 'free' },
      })
      await repository.create(channel)
      return channel
    }
    const channel = await connected('web-line')
    const link = await calls.create({
      caller: 'admin-1',
      channelId: channel.id,
      metadata: { plan: 'trial' },
    })
    assert.equal(link.maxSeconds, 120)
    assert.match(link.url, /\/voice\/line\?/) // the @webVoice of the method that answers it
    const page = await connect(link.url)
    await until(() => answered.length === 1)
    assert.match(sessions[0].config.instructions, /Sales/)
    assert.match(sessions[0].config.instructions, /Of t-1/)
    const { connection } = answered[0].call
    assert.equal(connection.channelName, webVoiceChannelName)
    assert.deepEqual(
      [connection.from, connection.channelId, connection.metadata],
      ['admin-1', channel.id, { teamId: 't-1', plan: 'trial' }],
    )
    page.ws.terminate()

    const removed = await calls.create({ caller: 'admin-1', channelId: channel.id })
    await repository.delete(channel)
    assert.equal((await (await connect(removed.url)).closed).code, 1011)
    await assert.rejects(calls.create({ caller: 'admin-1', channelId: channel.id }))

    const phone = await connected('only-phone')
    await assert.rejects(
      calls.create({ caller: 'a', channelId: phone.id }),
      /add @webVoice\(\) to LineController.onPhone/,
    )
    const chat = await connected('web-chat', 'telegram')
    await assert.rejects(calls.create({ caller: 'a', channelId: chat.id }), /is not for calls/)
  })

  test('to stop, takes no more calls', async () => {
    const { url } = await create()
    stopVoiceControllers(channels)
    const [error] = await once(new WebSocket(url), 'error')
    assert.match(error.message, /404/)
  })
})
