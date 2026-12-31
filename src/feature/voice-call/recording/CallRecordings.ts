import type { Response } from 'express'

import { CustomError } from '@/core/error'
import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { CallRecording } from './CallRecording'
import { CallRecordingRepository } from './CallRecordingRepository'
import { ICallRecordingSearch } from './ICallRecordingQueries'
import { RecordingStore } from './RecordingStore'
import { withLength } from './wav'

const DEFAULT_LIMIT = 50
const SWEEP_EVERY_MS = 10 * 60_000
const SWEPT_AT_ONCE = 100

const logger = new Logger('wabot:call-recordings')
const sweptAt = new WeakMap<RecordingStore, number>()

/**
 * The calls recorded with `answer(call, { record })`: list them, play them in a
 * page and delete them.
 *
 * It knows nothing about users: check that the recording is theirs (its
 * `metadata`) before giving it to them.
 */
@injectable()
export class CallRecordings {
  constructor(
    private repository: CallRecordingRepository,
    private store: RecordingStore,
  ) {}

  /** Newest first. */
  async list(asked: ICallRecordingSearch = {}): Promise<CallRecording[]> {
    // JSON drops it, and the filter would match everybody's.
    if (Object.values(asked.metadata ?? {}).includes(undefined!)) return []
    void this.sweep()
    return this.repository.search({
      ...asked,
      limit: asked.limit ?? DEFAULT_LIMIT,
      now: new Date(),
    })
  }

  /** `undefined` if there is none, or it expired. */
  async find(id: string): Promise<CallRecording | undefined> {
    const recording = await this.repository.find(id)
    if (!recording || isExpired(recording)) return undefined
    return recording
  }

  /** A WAV file: the caller on the left and the bot on the right. 1 MB each minute. */
  async read(recording: CallRecording): Promise<Buffer> {
    const file = isExpired(recording) ? undefined : await this.store.read(recording.id)
    if (!file) {
      throw new CustomError({
        httpCode: 404,
        code: 'RECORDING_NOT_FOUND',
        message: `The audio of the recording ${recording.id} is not in the store`,
        humanMessage: 'The recording is not available',
      })
    }
    return withLength(file)
  }

  /**
   * Answer a request with the audio, for the `<audio>` of a page. It gives the
   * part that the browser asks for: without it Safari does not play, and nobody
   * can move forward.
   */
  async send(recording: CallRecording, res: Response): Promise<void> {
    const file = await this.read(recording)
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.type('audio/wav')
    const ranges = res.req.range(file.length, { combine: true })
    if (ranges === -1) {
      res.setHeader('Content-Range', `bytes */${file.length}`)
      res.status(416).end()
      return
    }
    if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
      const [{ start, end }] = ranges
      res.setHeader('Content-Range', `bytes ${start}-${end}/${file.length}`)
      res.status(206).end(file.subarray(start, end + 1))
      return
    }
    res.status(200).end(file)
  }

  /** The audio, and that the call was recorded. */
  async delete(recording: CallRecording): Promise<void> {
    // In this order, what fails halfway can be tried again.
    await this.store.delete(recording.id)
    await this.repository.delete(recording)
  }

  /** @internal The expired ones go away; checked now and then. Never rejects. */
  async sweep(): Promise<void> {
    const last = sweptAt.get(this.store) ?? 0
    if (Date.now() - last < SWEEP_EVERY_MS) return
    sweptAt.set(this.store, Date.now())
    try {
      const expired = await this.repository.findExpired(new Date(), SWEPT_AT_ONCE)
      for (const recording of expired) await this.delete(recording)
      // There are more: the next one goes on.
      if (expired.length === SWEPT_AT_ONCE) sweptAt.delete(this.store)
    } catch (error) {
      logger.error('could not delete the expired recordings', error)
    }
  }
}

function isExpired({ expiresAt }: CallRecording): boolean {
  return expiresAt !== undefined && expiresAt.getTime() <= Date.now()
}
