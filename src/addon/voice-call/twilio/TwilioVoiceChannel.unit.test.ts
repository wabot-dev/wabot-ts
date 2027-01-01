import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { AddressInfo, connect } from 'node:net'
import test from 'node:test'
import { WebSocket } from 'ws'

import { container } from '@/core/injection'
import { HttpServerProvider } from '@/feature/http'
import { type IVoiceCall, runVoiceControllers, voiceController } from '@/feature/voice-call'
import { waitUntil } from '@/testing'
import { twilioVoice } from './@twilioVoice'
import { TwilioAccountRegistry } from './TwilioAccountRegistry'

const ORIGIN = 'https://bot.test'
const calls: IVoiceCall[] = []

@voiceController()
class PhoneController {
  @twilioVoice({ publicBaseUrl: ORIGIN, verifySignature: true, authToken: 'main' })
  async onCall(call: IVoiceCall) {
    calls.push(call)
  }

  @twilioVoice({ publicBaseUrl: ORIGIN, webhookPath: '/open', mediaPath: '/open/media' })
  async onOpenCall(call: IVoiceCall) {
    calls.push(call)
  }
}

test.describe('TwilioVoiceChannel', () => {
  const provider = container.resolve(HttpServerProvider)
  let base: string

  test.before(async () => {
    provider.deferListen() // listen on a port of our own
    container
      .resolve(TwilioAccountRegistry)
      .register({ accountSid: 'AC2', authToken: 'second', numbers: ['+15552223333'] })
    runVoiceControllers([PhoneController])
    const server = provider.getHttpServer().listen(0)
    await once(server, 'listening')
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  test.after(() => {
    provider.getHttpServer().closeAllConnections()
    provider.getHttpServer().close()
  })
  test.beforeEach(() => {
    calls.length = 0
  })

  /** Twilio's request for a call, and the parameters it gets for the stream. */
  async function announce(body: Record<string, string>, token = 'main', path?: string) {
    const target = path ?? '/voice/twilio/incoming'
    const signed = Object.keys(body)
      .sort()
      .map((name) => name + body[name])
      .join('')
    const response = await fetch(`http://${base}${target}`, {
      method: 'POST',
      headers: {
        'x-twilio-signature': createHmac('sha1', token)
          .update(ORIGIN + target + signed)
          .digest('base64'),
      },
      body: new URLSearchParams(body),
    })
    const twiml = await response.text()
    const parameters = [...twiml.matchAll(/<Parameter name="([^"]*)" value="([^"]*)"/g)]
    return {
      status: response.status,
      parameters: Object.fromEntries(parameters.map(([, name, value]) => [name, value])),
    }
  }

  async function stream(
    customParameters: Record<string, string>,
    { callSid = 'CA1', path = '/voice/twilio/media' } = {},
  ) {
    const ws = new WebSocket(`ws://${base}${path}`)
    const closed = once(ws, 'close').then(([code]) => code as number)
    await once(ws, 'open')
    const start = { streamSid: 'MZ1', callSid, customParameters }
    ws.send(JSON.stringify({ event: 'start', start }))
    return { ws, closed }
  }

  const ana = { From: '+573001112233', To: '+15551112222', CallSid: 'CA1' }

  test('answers a call that Twilio announced', async () => {
    const { status, parameters } = await announce(ana)
    assert.equal(status, 200)
    const { ws } = await stream(parameters)
    await waitUntil(async () => calls.length === 1, 2000, 5)
    assert.equal(calls[0].connection.from, '+573001112233')
    ws.terminate()
  })

  test('refuses a stream that nobody announced, or that says something else', async () => {
    const { parameters } = await announce(ana)
    const { ticket, ...plain } = parameters
    const refused = [
      stream(plain),
      stream({ ...plain, ticket: 'x' }),
      stream({ ...parameters, from: '+573009999999' }),
      stream(parameters, { callSid: 'CA2' }),
    ]
    for (const attempt of refused) assert.equal(await (await attempt).closed, 1008)
    assert.equal(calls.length, 0)
  })

  test('a stranger cannot stop the app, whatever they send', async () => {
    const ws = new WebSocket(`ws://${base}/voice/twilio/media`)
    await once(ws, 'open')
    ws.send('null')
    ws.close()
    await once(ws, 'close')

    const socket = connect(Number(base.split(':')[1]), '127.0.0.1')
    socket.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
    await new Promise((resolve) => setTimeout(resolve, 50))
    socket.destroy()
    assert.equal((await announce(ana)).status, 200)
  })

  test('refuses a webhook that Twilio did not sign', async () => {
    assert.equal((await announce(ana, 'guess')).status, 403)
  })

  test('takes the signature of the account of our number, also when we call', async () => {
    const inbound = { ...ana, To: '+15552223333' }
    const outbound = { ...ana, From: '+15552223333', To: '+573001112233' }
    for (const body of [inbound, outbound]) {
      const { status, parameters } = await announce(body, 'second')
      assert.equal(status, 200)
      const { ws } = await stream(parameters)
      await waitUntil(async () => calls.length === 1, 2000, 5)
      calls.length = 0
      ws.terminate()
    }
  })

  test('without verifySignature it works as before', async () => {
    const { ws } = await stream({ from: '+1' }, { path: '/open/media' })
    await waitUntil(async () => calls.length === 1, 2000, 5)
    ws.terminate()
  })
})
