import '@/addon/connected-channel'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { AddressInfo } from 'node:net'
import test from 'node:test'
import express from 'express'
import { WebSocket } from 'ws'

import { InMemoryLocker } from '@/addon/lock'
import { Env } from '@/core/env'
import { CustomError } from '@/core/error'
import { container } from '@/core/injection'
import { Secrets } from '@/core/secrets'
import {
  connectable,
  ConnectableMetadataStore,
  ConnectedChannelRepository,
  ConnectedChannels,
  CurrentChannel,
} from '@/feature/connected-channel'
import { ActiveChannels } from '@/feature/connected-channel/ActiveChannels'
import { CallReceiver } from '@/feature/connected-channel/CallReceiver'
import { ChannelReceiver } from '@/feature/connected-channel/ChannelReceiver'
import { HttpServerProvider, WebSocketRoutes } from '@/feature/http'
import {
  CurrentCall,
  drainVoiceCalls,
  type IVoiceCall,
  voiceController,
} from '@/feature/voice-call'
import { useMemoryRepositories, waitUntil } from '@/testing'
import { ITwilioNumber } from './TwilioApi'
import { twilioVoiceChannel } from './twilioVoiceChannelKind'

useMemoryRepositories()

const ACCOUNT = `AC${'a'.repeat(32)}`
const TRUNK = `TK${'b'.repeat(32)}`
const APPLICATION = `AP${'c'.repeat(32)}`
const ORIGIN = 'https://app.test'

/** Twilio's API, as its documentation says it answers. */
class FakeTwilio {
  token = 'token-1'
  numbers: ITwilioNumber[] = []
  requests: string[] = []
  callUpdates: { call: string; twiml: string }[] = []
  keepsApplications = false
  down = false
  private made = 0

  /** A number that nobody else has. */
  add(changes: Partial<ITwilioNumber> = {}): ITwilioNumber {
    const id = String(++this.made)
    const number: ITwilioNumber = {
      sid: `PN${id.padStart(32, '0')}`,
      phone_number: `+1555${id.padStart(7, '0')}`,
      friendly_name: `(555) ${id.padStart(7, '0')}`,
      capabilities: { voice: true },
      voice_url: '',
      voice_method: 'POST',
      voice_application_sid: '',
      trunk_sid: null,
      ...changes,
    }
    this.numbers.push(number)
    return number
  }

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input))
    const { method = 'GET' } = init
    this.requests.push(`${method} ${url.host}${url.pathname}`)
    if (this.down) throw new TypeError('fetch failed')
    const credentials = Buffer.from(`${ACCOUNT}:${this.token}`).toString('base64')
    const { Authorization } = init.headers as Record<string, string>
    if (Authorization !== `Basic ${credentials}`) {
      return Response.json({ code: 20003, message: 'Authenticate' }, { status: 401 })
    }
    if (url.host === 'trunking.twilio.com') {
      const [, trunk, sid] = /^\/v1\/Trunks\/(\w+)\/PhoneNumbers\/(\w+)$/.exec(url.pathname)!
      const number = this.numbers.find((item) => item.sid === sid && item.trunk_sid === trunk)
      if (!number || method !== 'DELETE') return new Response('', { status: 404 })
      number.trunk_sid = null
      return new Response(null, { status: 204 })
    }
    const resource = url.pathname.replace(`/2010-04-01/Accounts/${ACCOUNT}/`, '')
    const fields = Object.fromEntries((init.body as URLSearchParams) ?? [])
    const call = /^Calls\/(\w+)\.json$/.exec(resource)?.[1]
    if (call) {
      this.callUpdates.push({ call, twiml: fields.Twiml })
      return Response.json({ sid: call })
    }
    if (resource === 'IncomingPhoneNumbers.json') return Response.json(this.page(url))
    const sid = /^IncomingPhoneNumbers\/(\w+)\.json$/.exec(resource)?.[1]
    const number = this.numbers.find((item) => item.sid === sid)
    if (!number) return Response.json({ code: 20404 }, { status: 404 })
    if (method === 'POST') {
      if ('VoiceUrl' in fields) number.voice_url = fields.VoiceUrl
      if ('VoiceMethod' in fields) number.voice_method = fields.VoiceMethod
      if ('TrunkSid' in fields) number.trunk_sid = fields.TrunkSid
      if ('VoiceApplicationSid' in fields && !this.keepsApplications) {
        number.voice_application_sid = fields.VoiceApplicationSid
      }
    }
    return Response.json({ ...number })
  }

  /** Two numbers in each page, whatever is asked. */
  private page(url: URL) {
    const wanted = url.searchParams.get('PhoneNumber')
    const found = this.numbers.filter(
      ({ phone_number }) => !wanted || phone_number.includes(wanted.slice(1)),
    )
    const page = Number(url.searchParams.get('Page') ?? 0)
    url.searchParams.set('Page', String(page + 1))
    return {
      incoming_phone_numbers: found.slice(page * 2, page * 2 + 2),
      next_page_uri: found.length > page * 2 + 2 ? `${url.pathname}${url.search}` : null,
    }
  }
}

const twilio = new FakeTwilio()
const answered: { call: IVoiceCall; channel?: string; from?: string }[] = []
let botFails = false

@voiceController()
class PhoneController {
  constructor(
    private current: CurrentChannel,
    private currentCall: CurrentCall,
  ) {}

  @connectable({
    name: 'phone',
    channels: [twilioVoiceChannel()],
    maxSeconds: 0.3,
    unavailable: { text: 'Llame más tarde & gracias', language: 'es-MX' },
  })
  async onCall(call: IVoiceCall) {
    answered.push({
      call,
      channel: this.current.require().name,
      from: this.currentCall.require().from,
    })
    if (botFails) throw new Error('the key was revoked')
  }

  @connectable({ name: 'silent-phone', channels: [twilioVoiceChannel()] })
  async onOtherCall(call: IVoiceCall) {
    answered.push({ call })
    if (botFails) throw new Error('the key was revoked')
  }
}
assert.ok(PhoneController)

const env = {
  requireString: (name: string, given?: { default?: string }) =>
    ({ WABOT_PUBLIC_URL: ORIGIN, WABOT_SECRETS_KEY: secretsKey })[name] ?? given?.default ?? '',
} as unknown as Env
const secretsKey = randomBytes(32).toString('base64')
const repository = container.resolve(ConnectedChannelRepository)
const connectables = container.resolve(ConnectableMetadataStore)
const secrets = new Secrets(env)
const locker = new InMemoryLocker()
const active = new ActiveChannels(repository, secrets, locker)
const calls = new CallReceiver(repository, connectables, active, container.resolve(WebSocketRoutes))
const receiver = new ChannelReceiver(repository, connectables, active, env, calls)
const channels = new ConnectedChannels(repository, connectables, active, receiver, secrets, locker)

const realFetch = globalThis.fetch
const account = { accountSid: ACCOUNT, authToken: 'token-1' }
const connect = (number: ITwilioNumber, more: object = {}) =>
  channels.connect({
    to: 'phone',
    kind: 'twilio',
    name: 'Main line',
    config: { ...account, number: number.phone_number },
    ...more,
  })

const failsWith = (code: string, httpCode: number, message = /./) => {
  return (error: unknown) => {
    assert.ok(error instanceof CustomError, String(error))
    assert.deepEqual([error.code, error.httpCode], [code, httpCode])
    assert.match(error.message, message)
    return true
  }
}

test.beforeEach(() => {
  globalThis.fetch = twilio.fetch as typeof fetch
  twilio.token = 'token-1'
  twilio.numbers = []
  twilio.requests = []
  twilio.callUpdates = []
  twilio.keepsApplications = false
  twilio.down = false
  answered.length = 0
  botFails = false
})
test.afterEach(() => {
  globalThis.fetch = realFetch
})

test.describe('connecting a Twilio number', () => {
  test('asks for the account, and offers its numbers', async () => {
    const [option] = channels.options('phone')
    assert.equal(option.choose, 'number')
    assert.deepEqual(option.schema.required, ['accountSid', 'authToken', 'number'])
    assert.equal(option.schema.properties.authToken.format, 'password')

    const mine = twilio.add()
    const support = twilio.add({ friendly_name: 'Support' })
    twilio.add({ capabilities: { voice: false } })
    const trunk = twilio.add({ trunk_sid: TRUNK, voice_url: 'https://old.test/x' })
    const used = twilio.add({ voice_url: 'https://user:pass@other.test/voice?token=1' })
    const fresh = twilio.add({ voice_url: 'https://demo.twilio.com/welcome/voice/' })
    await connect(mine)

    assert.deepEqual(await channels.choices('phone', 'twilio', account), [
      { value: mine.phone_number, label: mine.phone_number, connected: true },
      { value: support.phone_number, label: `${support.phone_number} (Support)`, connected: false },
      {
        value: trunk.phone_number,
        label: trunk.phone_number,
        connected: false,
        inUse: `the SIP trunk ${TRUNK}`,
      },
      {
        value: used.phone_number,
        label: used.phone_number,
        connected: false,
        inUse: 'https://other.test/voice',
      },
      { value: fresh.phone_number, label: fresh.phone_number, connected: false },
    ])
  })

  test('says what is wrong with what was given', async () => {
    const choices = (config: object) => channels.choices('phone', 'twilio', config)
    await assert.rejects(
      choices({ accountSid: 'SK1', authToken: 'x' }),
      failsWith('CHANNEL_CONFIG_INVALID', 400, /: accountSid$/),
    )
    await assert.rejects(
      choices({ ...account, authToken: 'other' }),
      failsWith('CHANNEL_REJECTED', 422, /does not accept/),
    )
    const deaf = twilio.add({ capabilities: { voice: false } })
    await assert.rejects(connect(deaf), failsWith('CHANNEL_REJECTED', 422, /does not take calls/))
    const longer = twilio.add()
    const partOf = { ...longer, phone_number: longer.phone_number.slice(0, -1) }
    await assert.rejects(connect(partOf), failsWith('CHANNEL_REJECTED', 422, /is not a number of/))
    twilio.down = true
    await assert.rejects(connect(longer), failsWith('CHANNEL_NOT_VERIFIED', 502))
  })

  test('points the number to the app, and leaves it as it was when it is removed', async () => {
    const number = twilio.add()
    const channel = await connect(number)
    assert.equal(channel.status, 'active', channel.lastError)
    assert.equal(channel.label, number.phone_number)
    assert.equal(number.voice_url, `${ORIGIN}/_channels/twilio/${channel.key}`)
    await assert.rejects(connect(number), failsWith('CHANNEL_ALREADY_CONNECTED', 409))
    assert.ok(!JSON.stringify(channel).includes('token-1'))

    await channels.remove(channel.id)
    assert.equal(number.voice_url, '')
  })

  test('replaces what answered there only if it is asked, and gives it back', async () => {
    const before: Partial<ITwilioNumber>[] = [
      { voice_url: 'https://user:pass@other.test/voice', voice_method: 'GET' },
      { voice_application_sid: APPLICATION },
      { trunk_sid: TRUNK, voice_url: 'https://old.test/' },
    ]
    for (const use of before) {
      const number = twilio.add(use)
      const asItWas = { ...number }
      await assert.rejects(connect(number), failsWith('CHANNEL_IN_USE', 409))
      assert.deepEqual(number, asItWas)
      assert.equal(await repository.findOneByKindAndExternalId('twilio', number.sid), null)

      const channel = await connect(number, { replaceCurrent: true })
      assert.equal(channel.status, 'active', channel.lastError)
      assert.equal(number.voice_url, `${ORIGIN}/_channels/twilio/${channel.key}`)
      assert.ok(!number.trunk_sid && !number.voice_application_sid)
      assert.ok(!JSON.stringify(channel).includes('pass'), 'the password of the old URL is sealed')

      await channels.remove(channel.id)
      assert.deepEqual(number, asItWas)
    }
  })

  test('says so when Twilio does not take the application off, and nothing is lost', async () => {
    twilio.keepsApplications = true
    const number = twilio.add({ voice_application_sid: APPLICATION })
    const channel = await connect(number, { replaceCurrent: true })
    assert.equal(channel.status, 'failing')
    assert.match(channel.lastError!, new RegExp(`still sends the calls of .* to ${APPLICATION}`))

    twilio.keepsApplications = false
    assert.equal((await channels.resume(channel.id)).status, 'active')
    await channels.remove(channel.id)
    assert.equal(number.voice_application_sid, APPLICATION)
  })

  test('gives the number back also if setting it up stopped halfway', async (t) => {
    const number = twilio.add({ voice_url: 'https://other.test/voice' })
    const kind = connectables.getKind('phone', 'twilio') as any
    const { activate } = kind
    t.mock.method(kind, 'activate', async (channel: any) => {
      await activate(channel)
      throw new Error('the connection was lost')
    })
    const channel = await connect(number, { replaceCurrent: true })
    assert.equal(channel.status, 'failing')
    await channels.remove(channel.id)
    assert.equal(number.voice_url, 'https://other.test/voice')
  })

  test('does not touch a number that somebody changed in Twilio', async () => {
    const number = twilio.add({ voice_url: 'https://other.test/voice' })
    const channel = await connect(number, { replaceCurrent: true })
    number.voice_url = 'https://newer.test/voice'
    await channels.remove(channel.id)
    assert.equal(number.voice_url, 'https://newer.test/voice')
  })

  test('takes the address of a channel that is no longer there as free', async () => {
    const number = twilio.add({ voice_url: `${ORIGIN}/_channels/twilio/gone` })
    const channel = await connect(number)
    await channels.remove(channel.id)
    assert.equal(number.voice_url, '')
  })

  test('cannot be written to', async () => {
    const { id } = await connect(twilio.add())
    const to = { id: '+1', chatType: 'PRIVATE' as const, channelName: 'x', channelId: id }
    await assert.rejects(
      channels.send(to, { text: 'hi' }),
      failsWith('CHANNEL_WITHOUT_MESSAGES', 400),
    )
  })
})

test.describe('the calls of a connected Twilio number', () => {
  const provider = container.resolve(HttpServerProvider)
  let base: string

  test.before(async () => {
    provider.deferListen()
    const app = express()
    receiver.mount(app)
    const server = provider.getHttpServer()
    server.on('request', app)
    server.listen(0)
    await once(server, 'listening')
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  test.after(() => {
    provider.getHttpServer().closeAllConnections()
    provider.getHttpServer().close()
  })

  const CALL = `CA${'1'.repeat(32)}`

  /** Twilio announces a call of Ana. */
  async function announce(key: string, token = 'token-1') {
    const body: Record<string, string> = {
      CallSid: CALL,
      From: '+573001112233',
      To: '+15550000001',
    }
    const path = `/_channels/twilio/${key}`
    const signed = Object.keys(body).sort()
    const data = `${ORIGIN}${path}${signed.map((name) => name + body[name]).join('')}`
    const response = await realFetch(`http://${base}${path}`, {
      method: 'POST',
      headers: { 'x-twilio-signature': createHmac('sha1', token).update(data).digest('base64') },
      body: new URLSearchParams(body),
    })
    const text = await response.text()
    const parameters = [...text.matchAll(/<Parameter name="([^"]*)" value="([^"]*)"/g)]
    return {
      status: response.status,
      text,
      stream: /<Stream url="wss:\/\/app\.test([^"]*)"/.exec(text)?.[1],
      parameters: Object.fromEntries(parameters.map(([, name, value]) => [name, value])),
    }
  }

  async function open(path: string, customParameters: Record<string, string>, callSid = CALL) {
    const ws = new WebSocket(`ws://${base}${path}`)
    const closed = once(ws, 'close').then(([code]) => code as number)
    await once(ws, 'open')
    // At once, as Twilio does: while the app still looks for the channel.
    ws.send(JSON.stringify({ event: 'connected' }))
    ws.send(
      JSON.stringify({ event: 'start', start: { streamSid: 'MZ', callSid, customParameters } }),
    )
    ws.send(JSON.stringify({ event: 'media', media: { payload: 'aGk=' } }))
    return { ws, closed }
  }

  const answeredOne = () => waitUntil(async () => answered.length === 1, 2000, 5)

  test('reach the method with their channel, and last what they may', async () => {
    const { id, key } = await connect(twilio.add())
    const { status, stream, parameters } = await announce(key)
    assert.equal(status, 200)
    const startedAt = Date.now()
    const { closed } = await open(stream!, parameters)
    await answeredOne()
    const [{ call, channel, from }] = answered
    assert.deepEqual([channel, from], ['Main line', '+573001112233'])
    assert.equal(call.connection.channelId, id)
    assert.equal(call.connection.callId, CALL)
    const heard: string[] = []
    call.media.onAudio((audio) => heard.push(audio))
    assert.deepEqual(heard, ['aGk='])

    await closed
    const lasted = Date.now() - startedAt
    assert.ok(lasted >= 290 && lasted < 1500, `maxSeconds: it lasted ${lasted} ms`)
    assert.deepEqual(twilio.callUpdates, [], 'to hang up in time is no failure')
  })

  test('are refused if Twilio did not announce them', async () => {
    const one = await connect(twilio.add())
    const other = await connect(twilio.add())
    const { stream, parameters } = await announce(one.key)
    const { ticket, ...plain } = parameters
    const attempts = [
      open(stream!, plain),
      open(stream!, { ...parameters, from: '+573009999999' }),
      open(stream!, parameters, `CA${'2'.repeat(32)}`),
      open(`/_channels/twilio/${other.key}`, parameters), // the ticket is of another channel
      open('/_channels/twilio/nobody', parameters),
    ]
    for (const attempt of attempts) assert.equal(await (await attempt).closed, 1008)
    assert.ok(ticket)
    assert.equal(answered.length, 0)
  })

  test('a request without the signature of Twilio says nothing of the channel', async () => {
    const { id, key } = await connect(twilio.add())
    const response = await realFetch(`http://${base}/_channels/twilio/${key}`, {
      method: 'POST',
      body: new URLSearchParams({ CallSid: CALL }),
    })
    assert.equal(response.status, 401)
    assert.equal((await repository.findOrThrow(id)).status, 'active')
  })

  test('tell the caller when nobody can answer, and show why', async () => {
    const { id, key } = await connect(twilio.add())
    const say = /<Say language="es-MX">Llame más tarde &amp; gracias<\/Say>/

    const unsigned = await announce(key, 'token-2')
    assert.match(unsigned.text, say)
    const failing = await repository.findOrThrow(id)
    assert.equal(failing.status, 'failing')
    assert.match(failing.lastError!, /not signed with this Auth Token/)

    // The token was changed in Twilio, and then here.
    twilio.token = 'token-2'
    assert.equal((await channels.configure(id, { authToken: 'token-2' })).status, 'active')
    assert.ok((await announce(key, 'token-2')).stream)

    await channels.pause(id)
    assert.match((await announce(key, 'token-2')).text, say)
  })

  test('without a text, leave it to Twilio', async () => {
    const { id, key } = await connect(twilio.add(), { to: 'silent-phone' })
    assert.equal((await announce(key, 'guess')).status, 422)
    assert.ok((await announce(key)).stream)
    assert.equal((await repository.findOrThrow(id)).status, 'active', 'it works again')
    await channels.pause(id)
    assert.match((await announce(key)).text, /<Response><Reject reason="busy"\/><\/Response>/)

    await channels.resume(id)
    botFails = true
    const { stream, parameters } = await announce(key)
    const { closed } = await open(stream!, parameters)
    await closed
    assert.deepEqual(twilio.callUpdates, [])
  })

  test('tell the caller when the bot cannot start', async () => {
    botFails = true
    const { key } = await connect(twilio.add())
    const { stream, parameters } = await announce(key)
    const { closed } = await open(stream!, parameters)
    await closed
    const [{ call, twiml }] = twilio.callUpdates
    assert.equal(call, CALL)
    assert.match(twiml, /<Say language="es-MX">/)

    // Twilio cannot be told: it hangs up all the same.
    const again = await announce(key)
    twilio.down = true
    await (
      await open(again.stream!, again.parameters)
    ).closed
  })

  test('to stop, takes no more calls and waits for those in progress', async () => {
    const { key } = await connect(twilio.add())
    const { stream, parameters } = await announce(key)
    const { closed } = await open(stream!, parameters)
    await answeredOne()
    await receiver.stop()
    assert.match((await announce(key)).text, /<Say/)
    const late = new WebSocket(`ws://${base}${stream}`)
    const [error] = await once(late, 'error')
    assert.match(error.message, /404/)
    await drainVoiceCalls(20)
    await closed
  })
})
