import '@/addon/call-recording'

import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test, { afterEach, beforeEach, describe } from 'node:test'
import type { Response } from 'express'

import { LocalRecordingStore, MemoryRecordingStore } from '@/addon/call-recording'
import { Env } from '@/core/env'
import { container, inject } from '@/core/injection'
import { EXPRESS_RES, onGet, restController } from '@/feature/rest-controller'
import { isString } from '@/core/validation'
import { RestHarness, useMemoryRepositories, waitUntil } from '@/testing'
import { IVoiceCall } from '../IIncomingVoiceCall'
import { IVoiceMediaStream } from '../IVoiceMediaStream'
import {
  CallRecorder,
  CallRecording,
  CallRecordingRepository,
  CallRecordings,
  drainCallRecordings,
  ICallRecordingOptions,
  RecordingStore,
} from '.'

useMemoryRepositories()

class FakeMedia implements IVoiceMediaStream {
  readonly format = 'g711_ulaw' as const
  readonly noiseReduction = 'far_field' as const
  played: string[] = []
  cleared = 0
  private waiting: string[] = []
  private audio: ((audio: string) => void)[] = []
  private closing: (() => void)[] = []

  onAudio(listener: (audio: string) => void) {
    this.audio.push(listener)
    for (const audio of this.waiting.splice(0)) listener(audio)
  }
  onDtmf() {}
  onClose(listener: () => void) {
    this.closing.push(listener)
  }
  play(audio: string) {
    this.played.push(audio)
  }
  clear() {
    this.cleared++
  }
  ducked = false
  duck(on: boolean) {
    this.ducked = on
  }
  hangup() {
    for (const listener of this.closing.splice(0)) listener()
  }
  says(seconds: number, byte = 1) {
    const audio = Buffer.alloc(seconds * 8000, byte).toString('base64')
    if (this.audio.length === 0) this.waiting.push(audio)
    for (const listener of this.audio) listener(audio)
  }
}

class RecordingRequest {
  @isString() id!: string
}

@restController('/recordings')
class RecordingsController {
  constructor(
    private recordings: CallRecordings,
    @inject(EXPRESS_RES) private res: Response,
  ) {}
  @onGet('/:id')
  async play({ id }: RecordingRequest) {
    await this.recordings.send((await this.recordings.find(id))!, this.res)
  }
}

describe('recording calls', () => {
  const repository = container.resolve(CallRecordingRepository)
  let store: RecordingStore
  let recordings: CallRecordings

  beforeEach(() => {
    store = new MemoryRecordingStore()
    recordings = new CallRecordings(repository, store)
  })
  afterEach(async () => {
    await drainCallRecordings(1000)
    for (const recording of await repository.findAll()) await repository.delete(recording)
  })

  function answer(
    options: ICallRecordingOptions = {},
    connection: Partial<IVoiceCall['connection']> = {},
  ) {
    const media = new FakeMedia()
    const call: IVoiceCall = {
      connection: {
        callId: 'CA1',
        from: '+1',
        to: '+2',
        direction: 'inbound',
        channelName: 'TwilioVoiceChannel',
        ...connection,
      },
      media,
    }
    const recorder = new CallRecorder(repository, store, recordings)
    const tape = recorder.record(call, options)
    // Recording a call does not change how it is heard.
    assert.deepEqual([tape.format, tape.noiseReduction], [media.format, media.noiseReduction])
    tape.duck?.(true)
    assert.equal(media.ducked, true)
    return { media, tape }
  }

  /** A whole call of some seconds. */
  async function call(
    options: ICallRecordingOptions = {},
    connection: Partial<IVoiceCall['connection']> = {},
  ): Promise<CallRecording> {
    const { media, tape } = answer(options, connection)
    tape.onAudio(() => {})
    media.says(2)
    media.hangup()
    await drainCallRecordings(1000)
    const [last] = await recordings.list({ limit: 1 })
    return last
  }

  test('the call goes on the same, and is kept with both sides', async () => {
    const { media, tape } = answer(
      { metadata: { campaign: 'x' } },
      { channelId: 'ch-1', metadata: { teamId: 't-1' } },
    )
    media.says(1, 7) // before anybody listens
    const first: string[] = []
    const second: string[] = []
    tape.onAudio((audio) => first.push(audio))
    tape.onAudio((audio) => second.push(audio))
    const spoken = Buffer.alloc(8000, 9).toString('base64')
    tape.play(spoken)
    media.says(1)
    tape.clear()
    media.says(1)
    assert.deepEqual([first.length, second.length], [3, 2])
    assert.deepEqual([media.played, media.cleared], [[spoken], 1])

    await waitUntil(async () => (await recordings.list()).length === 1, 1000, 5)
    const [going] = await recordings.list()
    assert.deepEqual([going.status, going.seconds], ['recording', undefined])

    tape.hangup()
    await drainCallRecordings(1000)
    const recording = (await recordings.find(going.id))!
    assert.deepEqual(
      [recording.status, recording.seconds, recording.callId, recording.channelId],
      ['ready', 3, 'CA1', 'ch-1'],
    )
    assert.deepEqual(recording.metadata, { teamId: 't-1', campaign: 'x' })
    const file = await recordings.read(recording)
    assert.equal(file.length, 58 + 3 * 16_000)
    assert.equal(file[58], 7) // the caller, on the left
    assert.equal(file[58 + 24_000 + 1], 9) // the bot, on the right
  })

  test('nothing is kept of a call where nobody got to talk', async () => {
    answer().media.hangup()
    await drainCallRecordings(1000)
    assert.deepEqual(await repository.findAll(), [])
  })

  test('if it cannot be kept, the call goes on and it says so', async () => {
    const heard: string[] = []
    store.write = async (_id, audio) => {
      let pieces = 0
      for await (const _ of audio) if (++pieces === 2) throw new Error('disk full')
    }
    const { media, tape } = answer()
    tape.onAudio((audio) => heard.push(audio))
    media.says(1)
    await drainCallRecordings(1000) // it does not wait for the call to end
    media.says(1)
    assert.equal(heard.length, 2)
    const [recording] = await recordings.list()
    assert.deepEqual([recording.status, recording.seconds], ['failed', 1])

    store.write = () => Promise.reject(new Error('read-only disk'))
    answer({}, { callId: 'CA3' })
    await drainCallRecordings(1000)
    assert.deepEqual(
      (await repository.findAll()).map(({ callId, status }) => [callId, status]).sort(),
      [
        ['CA1', 'failed'],
        ['CA3', 'failed'],
      ],
    )

    const down = { create: () => Promise.reject(new Error('no database')) }
    const recorder = new CallRecorder(down as any, store, recordings)
    const connection = { callId: 'CA2', from: '', to: '', direction: 'inbound', channelName: '' }
    const other = new FakeMedia()
    recorder.record({ connection, media: other } as IVoiceCall, {}).onAudio((a) => heard.push(a))
    await drainCallRecordings(1000)
    other.says(1)
    assert.equal(heard.length, 3)
  })

  test('lists the ones of a team or a channel, newest first and in pages', async () => {
    const ids: string[] = []
    for (const [teamId, channelId] of [
      ['a', 'c1'],
      ['b', 'c2'],
      ['a', 'c3'],
    ]) {
      ids.push((await call({}, { channelId, metadata: { teamId } })).id)
      await new Promise((resolve) => setTimeout(resolve, 3))
    }
    const found = async (asked: Parameters<CallRecordings['list']>[0]) =>
      (await recordings.list(asked)).map(({ id }) => ids.indexOf(id))
    assert.deepEqual(await found({}), [2, 1, 0])
    assert.deepEqual(await found({ metadata: { teamId: 'a' } }), [2, 0])
    assert.deepEqual(await found({ channelId: 'c2' }), [1])
    assert.deepEqual(await found({ metadata: { teamId: undefined! } }), [])
    const [last] = await recordings.list({ limit: 1 })
    assert.deepEqual(await found({ before: last.createdAt, limit: 1 }), [1])
  })

  test('deletes the audio with it', async () => {
    const recording = await call()
    await recordings.delete(recording)
    assert.equal(await recordings.find(recording.id), undefined)
    assert.equal(await store.read(recording.id), undefined)
    await assert.rejects(recordings.read(recording), { code: 'RECORDING_NOT_FOUND', httpCode: 404 })
  })

  test('deleted during the call, nothing of it is left', async () => {
    const write = store.write.bind(store)
    store.write = async (id, audio) => {
      const pieces: Buffer[] = [] // as a bucket, that has the file only at the end
      for await (const piece of audio) pieces.push(piece)
      await write(id, Readable.from(pieces))
    }
    const { media, tape } = answer()
    tape.onAudio(() => {})
    media.says(1)
    await waitUntil(async () => (await recordings.list()).length === 1, 1000, 5)
    const [recording] = await recordings.list()
    await recordings.delete(recording)
    media.says(1)
    media.hangup()
    await drainCallRecordings(1000)
    assert.equal(await repository.find(recording.id), null)
    assert.equal(await store.read(recording.id), undefined)
  })

  test('after keepDays nobody gets it, and it is deleted', async () => {
    const kept = await call({ keepDays: 1 })
    const days = (kept.expiresAt!.getTime() - Date.now()) / 86_400_000
    assert.ok(days > 0.99 && days <= 1)

    await call({ keepDays: 0.02 / 86_400 })
    const old = (await repository.findAll()).find(({ id }) => id !== kept.id)!
    await waitUntil(async () => (await recordings.find(old.id)) === undefined, 1000, 5)
    await assert.rejects(recordings.read(old), { code: 'RECORDING_NOT_FOUND' })
    assert.deepEqual(
      (await recordings.list()).map(({ id }) => id),
      [kept.id],
    )
    // The app checks it now and then: another one of it does it now.
    const audio = await store.read(old.id)
    assert.ok(audio)
    const other: RecordingStore = Object.assign(new RecordingStore(), {
      delete: (id: string) => store.delete(id),
    })
    await new CallRecordings(repository, other).sweep()
    assert.equal(await store.read(old.id), undefined)
    assert.equal(await repository.find(old.id), null)
    assert.throws(() => answer({ keepDays: 0 }), /keepDays must be more than 0/)
  })

  test('a page plays it, and moves forward in it', async () => {
    const recording = await call()
    const api = await RestHarness.create({
      controllers: [RecordingsController],
      register: [[RecordingStore, store]],
    })
    try {
      const url = `${(api as any).baseUrl}/recordings/${recording.id}`
      const whole = await fetch(url)
      const file = Buffer.from(await whole.arrayBuffer())
      assert.deepEqual([whole.status, whole.headers.get('content-type')], [200, 'audio/wav'])
      assert.equal(whole.headers.get('accept-ranges'), 'bytes')
      assert.equal(whole.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(file, await recordings.read(recording))

      const part = await fetch(url, { headers: { range: 'bytes=0-1' } })
      assert.equal(part.status, 206)
      assert.equal(part.headers.get('content-range'), `bytes 0-1/${file.length}`)
      assert.equal(await part.text(), 'RI')
      const rest = await fetch(url, { headers: { range: 'bytes=20000-' } })
      assert.deepEqual(Buffer.from(await rest.arrayBuffer()), file.subarray(20_000))
      const beyond = await fetch(url, { headers: { range: 'bytes=9999999-' } })
      assert.equal(beyond.status, 416)
    } finally {
      await api.close()
    }
  })

  test('on disk, what was said is there while the call goes on', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wabot-recordings-'))
    try {
      store = new LocalRecordingStore({ requireString: () => dir } as unknown as Env)
      recordings = new CallRecordings(repository, store)
      const { media, tape } = answer()
      tape.onAudio(() => {})
      media.says(1)
      await waitUntil(async () => (await repository.findAll()).length === 1, 1000, 5)
      const [{ id }] = await repository.findAll()
      await waitUntil(async () => (await store.read(id))?.length === 58 + 16_000, 1000, 5)
      media.says(1)
      media.hangup()
      await drainCallRecordings(1000)
      const recording = (await recordings.find(id))!
      assert.equal((await recordings.read(recording)).length, 58 + 32_000)
      assert.deepEqual(await readdir(dir), [`${id}.wav`])
      await recordings.delete(recording)
      assert.deepEqual(await readdir(dir), [])
      assert.equal(await store.read(id), undefined)
      await assert.rejects(store.read('../secret'), /is not the id/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
