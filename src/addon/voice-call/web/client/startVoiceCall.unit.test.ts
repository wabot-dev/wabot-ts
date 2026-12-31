import assert from 'node:assert/strict'
import test from 'node:test'
import { startVoiceCall, type VoiceCallState } from './startVoiceCall'

// The browser's parts, only as far as the call uses them. The real audio path
// is in webVoiceWorklet.unit.test.ts.

const LINK = 'wss://app.test/voice/web?call=x'

class FakeTrack extends EventTarget {
  enabled = true
  readyState = 'live'
  stop() {
    this.readyState = 'ended'
  }
}
class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null
  got: unknown[] = []
  postMessage(data: unknown) {
    this.got.push(data)
  }
}
class FakeNode {
  port = new FakePort()
  connect() {}
  disconnect() {}
}
class FakeContext {
  static last: FakeContext
  static plays = true
  static modules: string[] = []
  state = 'suspended'
  destination = {}
  baseLatency = 0
  outputLatency = 0
  audioWorklet = { addModule: async (url: string) => void FakeContext.modules.push(url) }
  constructor() {
    FakeContext.last = this
  }
  async resume() {
    if (!FakeContext.plays) return new Promise<void>(() => {})
    this.state = 'running'
  }
  async close() {
    this.state = 'closed'
  }
  createMediaStreamSource() {
    return new FakeNode()
  }
}
class FakeSocket {
  static readonly OPEN = 1
  static last: FakeSocket | undefined
  static opens = (socket: FakeSocket) => socket.say({ type: 'ready' })
  readyState = 1
  binaryType = ''
  sent: unknown[] = []
  onmessage = (_: { data: unknown }) => {}
  onclose = (_: { code: number; reason: string }) => {}
  constructor(readonly url: string) {
    FakeSocket.last = this
    setImmediate(() => FakeSocket.opens(this))
  }
  say(message: object) {
    this.onmessage({ data: JSON.stringify(message) })
  }
  send(data: unknown) {
    this.sent.push(data)
  }
  drop(code: number, reason = '') {
    this.readyState = 3
    this.onclose({ code, reason })
  }
  close() {
    this.readyState = 3
  }
}

let node: FakeNode
let tracks: FakeTrack[]
let microphone: () => Promise<unknown>

const define = (name: string, value: unknown) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })

test.describe('startVoiceCall', () => {
  const names = ['AudioContext', 'AudioWorkletNode', 'WebSocket', 'navigator']
  const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  test.after(() => {
    names.forEach((name, i) => {
      if (before[i]) Object.defineProperty(globalThis, name, before[i])
      else delete (globalThis as Record<string, unknown>)[name]
    })
  })

  test.beforeEach(() => {
    tracks = [new FakeTrack()]
    const stream = { getTracks: () => tracks, getAudioTracks: () => tracks }
    microphone = async () => stream
    FakeContext.plays = true
    FakeContext.modules = []
    FakeSocket.last = undefined
    FakeSocket.opens = (socket) => socket.say({ type: 'ready' })
    define('AudioContext', FakeContext)
    define(
      'AudioWorkletNode',
      class extends FakeNode {
        constructor() {
          super()
          node = this
        }
      },
    )
    define('WebSocket', FakeSocket)
    define('navigator', { mediaDevices: { getUserMedia: () => microphone() } })
  })

  const released = () => {
    assert.ok(tracks.every((track) => track.readyState === 'ended'))
    assert.equal(FakeContext.last.state, 'closed')
  }
  const post = (data: unknown) => node.port.onmessage?.({ data })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

  test('goes through its states, and hangs up', async () => {
    const states: VoiceCallState[] = []
    const call = await startVoiceCall(LINK, { onState: (state) => states.push(state) })
    assert.equal(call.state, 'listening')
    assert.deepEqual(FakeContext.modules, ['https://app.test/voice/web/worklet.js'])

    post({ playing: true })
    post({ playing: false })
    call.hangUp()
    call.hangUp()
    assert.equal(await call.ended, 'hung-up')
    assert.deepEqual(states, ['connecting', 'listening', 'speaking', 'listening', 'ended'])
    assert.equal(FakeSocket.last!.readyState, 3)
    released()
  })

  test('carries the audio and the marks between the processor and the app', async () => {
    const call = await startVoiceCall(LINK)
    const socket = FakeSocket.last!
    const [fromMicrophone, fromBot] = [new ArrayBuffer(2), new ArrayBuffer(4)]
    post(fromMicrophone)
    socket.onmessage({ data: fromBot })
    socket.say({ type: 'clear' })
    socket.say({ type: 'drain', id: 3 })
    assert.deepEqual(node.port.got, [fromBot, { clear: true }, { drain: 3 }])
    post({ drained: 3 })
    await settle()
    assert.deepEqual(socket.sent, [fromMicrophone, '{"type":"drained","id":3}'])
    call.hangUp()
  })

  test('asks for the link when the microphone is already allowed', async () => {
    const order: string[] = []
    const allowed = microphone
    microphone = async () => {
      order.push('microphone')
      return allowed()
    }
    const call = await startVoiceCall(async () => {
      order.push('link')
      return LINK
    })
    assert.deepEqual(order, ['microphone', 'link'])
    call.hangUp()
  })

  test('muted, the bot goes on hearing silence', async () => {
    const call = await startVoiceCall(LINK)
    call.muted = true
    assert.equal(tracks[0].enabled, false)
    assert.equal(tracks[0].readyState, 'live')
    call.muted = false
    assert.equal(tracks[0].enabled, true)
    call.hangUp()
  })

  test('says why the call ended', async () => {
    const ends: [() => void, string][] = [
      [() => FakeSocket.last!.drop(1000, 'bot-ended'), 'bot-ended'],
      [() => FakeSocket.last!.drop(1000, 'time-limit'), 'time-limit'],
      [() => FakeSocket.last!.drop(1006), 'lost'],
      [() => tracks[0].dispatchEvent(new Event('ended')), 'microphone-lost'],
    ]
    for (const [end, reason] of ends) {
      tracks = [new FakeTrack()]
      const call = await startVoiceCall(LINK)
      end()
      assert.equal(await call.ended, reason)
      released()
    }
  })

  const fails = (link: Parameters<typeof startVoiceCall>[0], code: string) =>
    assert.rejects(startVoiceCall(link), { name: 'VoiceCallError', code })

  test('says why the call did not begin, and releases everything', async () => {
    FakeSocket.opens = (socket) => socket.drop(4401, 'LINK_USED')
    await fails(LINK, 'LINK_USED')
    released()
    FakeSocket.opens = (socket) => socket.drop(1006)
    await fails(LINK, 'UNREACHABLE')
    released()
  })

  test('says what is wrong with the microphone', async () => {
    for (const [name, code] of [
      ['NotAllowedError', 'MICROPHONE_DENIED'],
      ['NotFoundError', 'MICROPHONE_NOT_FOUND'],
      ['NotReadableError', 'MICROPHONE_FAILED'],
    ]) {
      microphone = async () => {
        throw Object.assign(new Error(), { name })
      }
      await fails(LINK, code)
      assert.equal(FakeContext.last.state, 'closed')
    }
    define('navigator', {}) // what a page without https gets
    await fails(LINK, 'NOT_SUPPORTED')
  })

  test('does not wait forever for a browser that plays no sound', async () => {
    FakeContext.plays = false
    await fails(LINK, 'NEEDS_CLICK')
    released()
  })

  test("gives the app's own error when it makes no link", async () => {
    const error = new Error('not logged in')
    await assert.rejects(
      startVoiceCall(async () => {
        throw error
      }),
      error,
    )
    released()
  })

  test('its signal cancels it while it connects, and hangs up later', async () => {
    const early = new AbortController()
    early.abort()
    await assert.rejects(startVoiceCall(LINK, { signal: early.signal }), { code: 'CANCELLED' })

    // The person answers the permission when the component is already gone.
    const waiting = new AbortController()
    const allowed = microphone
    let allow = () => {}
    microphone = () => new Promise((resolve) => (allow = () => resolve(allowed())))
    const starting = startVoiceCall(LINK, { signal: waiting.signal })
    waiting.abort()
    await assert.rejects(starting, { code: 'CANCELLED' })
    allow()
    await settle()
    released()
    assert.equal(FakeSocket.last, undefined)

    microphone = allowed
    tracks = [new FakeTrack()]
    const later = new AbortController()
    const call = await startVoiceCall(LINK, { signal: later.signal })
    later.abort()
    assert.equal(await call.ended, 'hung-up')
    released()
  })
})
