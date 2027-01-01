import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ITwilioMediaSocket,
  ITwilioStreamStart,
  TwilioVoiceMediaStream,
} from './TwilioVoiceMediaStream'

class FakeSocket implements ITwilioMediaSocket {
  sent: any[] = []
  closed = false
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {
    this.closed = true
  }
}

const startMessage = (over: Record<string, any> = {}) =>
  JSON.stringify({
    event: 'start',
    start: {
      streamSid: 'MZ123',
      callSid: 'CA999',
      customParameters: { from: '+573001112233', to: '+576011234567' },
      ...over,
    },
  })

const mediaMessage = (payload: string) => JSON.stringify({ event: 'media', media: { payload } })

test.describe('TwilioVoiceMediaStream', () => {
  test('fires onStart with streamSid, callSid and custom parameters', () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    const starts: ITwilioStreamStart[] = []
    media.onStart((s) => starts.push(s))

    media.handleMessage(startMessage())

    assert.equal(starts.length, 1)
    assert.equal(starts[0].streamSid, 'MZ123')
    assert.equal(starts[0].callSid, 'CA999')
    assert.equal(starts[0].customParameters.from, '+573001112233')
  })

  test('buffers inbound audio until a listener attaches, then flushes', () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    media.handleMessage(startMessage())
    media.handleMessage(mediaMessage('AAAA')) // arrives before onAudio

    const got: string[] = []
    media.onAudio((a) => got.push(a))
    assert.deepEqual(got, ['AAAA']) // flushed on registration

    media.handleMessage(mediaMessage('BBBB')) // arrives after
    assert.deepEqual(got, ['AAAA', 'BBBB'])
  })

  test('keeps some seconds of audio at most, and none before the start', () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    const second = 'A'.repeat(10_668) // 8000 bytes
    media.handleMessage(mediaMessage(second)) // it could be anybody
    media.handleMessage(startMessage())
    for (let i = 0; i < 100; i++) media.handleMessage(mediaMessage(second))

    let kept = 0
    media.onAudio(() => kept++)
    assert.equal(kept, 14)
  })

  test('ignores what is not a message of Twilio', () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    for (const raw of ['null', '5', '"start"', '[]', '{}', 'hello']) media.handleMessage(raw)
  })

  test('forwards DTMF digits', () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    const digits: string[] = []
    media.onDtmf((d) => digits.push(d))
    media.handleMessage(JSON.stringify({ event: 'dtmf', dtmf: { digit: '5' } }))
    assert.deepEqual(digits, ['5'])
  })

  test('play() sends a media frame tagged with the streamSid', () => {
    const socket = new FakeSocket()
    const media = new TwilioVoiceMediaStream(socket)

    media.play('early') // no streamSid yet → dropped
    assert.equal(socket.sent.length, 0)

    media.handleMessage(startMessage())
    media.play('spoken')
    const mediaMsg = socket.sent.find((m) => m.event === 'media')
    assert.deepEqual(mediaMsg, { event: 'media', streamSid: 'MZ123', media: { payload: 'spoken' } })
  })

  test('play() also emits a mark and tracks pending playback', () => {
    const socket = new FakeSocket()
    const media = new TwilioVoiceMediaStream(socket)
    media.handleMessage(startMessage())

    media.play('a')
    media.play('b')
    const marks = socket.sent.filter((m) => m.event === 'mark')
    assert.equal(marks.length, 2)
    assert.equal(media.pendingPlayback, 2)

    // Twilio confirms the first chunk played.
    const fired: string[] = []
    media.onMark((name) => fired.push(name))
    media.handleMessage(JSON.stringify({ event: 'mark', mark: { name: marks[0].mark.name } }))
    assert.equal(media.pendingPlayback, 1)
    assert.deepEqual(fired, [marks[0].mark.name])
  })

  test('clear() sends a clear event and resets pending playback', () => {
    const socket = new FakeSocket()
    const media = new TwilioVoiceMediaStream(socket)
    media.handleMessage(startMessage())
    media.play('a')
    media.clear()
    assert.deepEqual(socket.sent.at(-1), { event: 'clear', streamSid: 'MZ123' })
    assert.equal(media.pendingPlayback, 0)
  })

  test('waitForDrain resolves immediately when nothing is queued', async () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    media.handleMessage(startMessage())
    await media.waitForDrain() // no pending marks → resolves right away
  })

  test('waitForDrain resolves once Twilio confirms all queued chunks played', async () => {
    const socket = new FakeSocket()
    const media = new TwilioVoiceMediaStream(socket)
    media.handleMessage(startMessage())
    media.play('a')
    media.play('b')
    const marks = socket.sent.filter((m) => m.event === 'mark')

    let drained = false
    const draining = media.waitForDrain().then(() => (drained = true))

    media.handleMessage(JSON.stringify({ event: 'mark', mark: { name: marks[0].mark.name } }))
    await new Promise((r) => setImmediate(r))
    assert.equal(drained, false) // one chunk still outstanding

    media.handleMessage(JSON.stringify({ event: 'mark', mark: { name: marks[1].mark.name } }))
    await draining
    assert.equal(drained, true)
    assert.equal(media.pendingPlayback, 0)
  })

  test('waitForDrain resolves after the timeout when a mark never arrives', async () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    media.handleMessage(startMessage())
    media.play('a') // outstanding, never confirmed
    await media.waitForDrain(10) // times out and resolves
  })

  test('waitForDrain resolves when the stream closes mid-playback', async () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    media.handleMessage(startMessage())
    media.play('a')
    const draining = media.waitForDrain()
    media.handleClose()
    await draining
  })

  test('stop event closes the stream once and notifies listeners', () => {
    const socket = new FakeSocket()
    const media = new TwilioVoiceMediaStream(socket)
    let closes = 0
    media.onClose(() => closes++)

    media.handleMessage(startMessage())
    media.handleMessage(JSON.stringify({ event: 'stop' }))
    media.handleClose() // socket close after stop → still only one close

    assert.equal(closes, 1)
    assert.equal(socket.closed, true)
  })

  test('tells a late listener that the call already ended', () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    media.handleClose()
    let closes = 0
    media.onClose(() => closes++)
    assert.equal(closes, 1)
  })

  test('ignores malformed messages', () => {
    const media = new TwilioVoiceMediaStream(new FakeSocket())
    assert.doesNotThrow(() => media.handleMessage('not json'))
  })
})
