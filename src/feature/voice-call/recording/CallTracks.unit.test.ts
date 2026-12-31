import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { CallTracks } from './CallTracks'
import { withLength, wavHeader } from './wav'

/** Seconds of audio of a phone, all of the same byte. */
const phone = (seconds: number, byte: number) => Buffer.alloc(seconds * 8000, byte)
const CALLER = 1
const BOT = 2

/** What is heard in each side, like `caller 0-1, 2-3` in seconds. */
function heard(file: Buffer, channel: 0 | 1): string {
  const spans: string[] = []
  let from: number | undefined
  for (let i = 0; i <= file.length / 2; i++) {
    const sounds = i < file.length / 2 && file[i * 2 + channel] !== 0xff
    if (sounds && from === undefined) from = i
    if (!sounds && from !== undefined) {
      spans.push(`${from / 8000}-${i / 8000}`)
      from = undefined
    }
  }
  return spans.join(', ')
}

function call(format: 'g711_ulaw' | 'pcm16' = 'g711_ulaw') {
  let now = 0
  const tracks = new CallTracks(format, () => now * 1000)
  /** The caller talks, or is silent, in pieces of a tenth of a second. */
  const pass = (seconds: number, byte = 0xff) => {
    for (let i = 0; i < Math.round(seconds * 10); i++) {
      now = Math.round(now * 10 + 1) / 10
      tracks.callerSaid(phone(0.1, byte))
    }
  }
  return { tracks, pass, wait: (seconds: number) => (now += seconds) }
}

describe('CallTracks', () => {
  test('each side is in its channel, when it was heard', () => {
    const { tracks, pass } = call()
    pass(1, CALLER)
    // It arrives at once, and is heard one piece after the other.
    tracks.botSaid(phone(1, BOT))
    tracks.botSaid(phone(0.5, BOT))
    pass(2)
    pass(1, CALLER)
    const file = tracks.end()
    assert.equal(heard(file, 0), '0-1, 3-4')
    assert.equal(heard(file, 1), '1-2.5')
  })

  test('what an interruption drops is not in it', () => {
    const { tracks, pass } = call()
    tracks.botSaid(phone(5, BOT))
    tracks.botSaid(phone(5, BOT))
    pass(2)
    tracks.botInterrupted()
    pass(1, CALLER)
    tracks.botSaid(phone(0.5, BOT))
    pass(1)
    const file = tracks.end()
    assert.equal(heard(file, 0), '2-3')
    assert.equal(heard(file, 1), '0-2, 3-3.5')
  })

  test('it ends with the call, not with what the bot had left to say', () => {
    const { tracks, pass, wait } = call()
    pass(1, CALLER)
    tracks.botSaid(phone(9, BOT))
    wait(0.5)
    const file = tracks.end()
    assert.equal(heard(file, 1), '1-1.5')
    assert.equal(file.length / 16_000, 1.5)
  })

  test('taken in pieces it is the same', () => {
    const { tracks, pass } = call()
    const pieces: Buffer[] = []
    pass(0.5, CALLER)
    tracks.botSaid(phone(2, BOT))
    for (let i = 0; i < 5; i++) {
      pass(0.3)
      pieces.push(tracks.take())
      assert.equal(tracks.ready, 0)
    }
    pieces.push(tracks.end())
    const file = Buffer.concat(pieces)
    assert.equal(heard(file, 0), '0-0.5')
    assert.equal(heard(file, 1), '0.5-2')
  })

  test('the audio that waited for somebody to answer does not move the bot', () => {
    const { tracks, pass, wait } = call()
    wait(1)
    tracks.callerSaid(phone(3, CALLER)) // two seconds waited before the recording
    tracks.botSaid(phone(1, BOT))
    pass(2)
    assert.equal(heard(tracks.end(), 1), '3-4')
  })

  test('if the network stops for a while, both sides go on together', () => {
    const { tracks, pass, wait } = call()
    pass(1)
    wait(2)
    tracks.botSaid(phone(1, BOT))
    tracks.callerSaid(phone(2, CALLER)) // it arrives late, all at once
    pass(2)
    const file = tracks.end()
    assert.equal(heard(file, 0), '1-3')
    assert.equal(heard(file, 1), '3-4')
  })

  test('a call from a page is kept like one by phone', () => {
    let now = 0
    const tracks = new CallTracks('pcm16', () => now * 1000)
    const second = Buffer.alloc(48_000)
    for (let i = 0; i < 24_000; i++) {
      second.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)), i * 2)
    }
    now = 1
    tracks.callerSaid(second)
    now = 2
    tracks.callerSaid(Buffer.alloc(48_000))
    const file = tracks.end()
    assert.equal(file.length, 32_000)
    const loud = (from: number) =>
      file.subarray(from, from + 14_000).filter((byte, i) => i % 2 === 0 && byte !== 0xff).length
    assert.ok(loud(0) > 6000)
    assert.equal(loud(17_000), 0)
  })
})

describe('the WAV file', () => {
  test('says how long it is when it is read', () => {
    const file = withLength(Buffer.concat([wavHeader(), Buffer.alloc(16_001, 0xff)]))
    assert.equal(file.length, 58 + 16_000) // the half sample that a crash left is not
    assert.equal(file.toString('latin1', 0, 4), 'RIFF')
    assert.equal(file.readUInt32LE(4), file.length - 8)
    assert.equal(file.readUInt32LE(46), 8000)
    assert.equal(file.readUInt32LE(54), 16_000)
  })
})
