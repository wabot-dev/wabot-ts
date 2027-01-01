import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { Env } from '@/core/env'
import { injectable } from '@/core/injection'
import { RecordingStore } from '@/feature/voice-call'

const DEFAULT_DIR = '.wabot/recordings'
const ID = /^[\w-]{1,100}$/

/**
 * The recorded calls on the app's own disk, under `WABOT_RECORDINGS_DIR`
 * (default `.wabot/recordings`). It must be a disk that stays when the app is
 * deployed again; with several instances, one that they share, or a bucket.
 */
@injectable()
export class LocalRecordingStore extends RecordingStore {
  private readonly dir: string

  constructor(env: Env) {
    super()
    this.dir = resolve(
      process.cwd(),
      env.requireString('WABOT_RECORDINGS_DIR', { default: DEFAULT_DIR }),
    )
  }

  async write(id: string, audio: AsyncIterable<Buffer>): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await pipeline(Readable.from(audio), createWriteStream(this.path(id), { mode: 0o600 }))
  }

  async read(id: string): Promise<Buffer | undefined> {
    try {
      return await readFile(this.path(id))
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return undefined
      throw error
    }
  }

  async delete(id: string): Promise<void> {
    await rm(this.path(id), { force: true })
  }

  private path(id: string): string {
    if (!ID.test(id)) throw new Error(`'${id}' is not the id of a recording`)
    return join(this.dir, `${id}.wav`)
  }
}
