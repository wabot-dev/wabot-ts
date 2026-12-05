import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { Env } from '@/core/env'
import { injectable } from '@/core/injection'
import { type IUploadedFile, UploadStore } from '@/feature/upload/UploadStore'

const DEFAULT_DIR = '.wabot/uploads'
const ID = /^[0-9a-f-]{36}$/

interface IStoredFile extends Omit<IUploadedFile, 'receivedAt'> {
  receivedAt: number
}

/**
 * Uploaded files on the app's own disk, under `WABOT_UPLOADS_DIR` (default
 * `.wabot/uploads`): the file and a `.json` next to it. Fine for one
 * instance; with several, every upload must reach the one that reads it, so
 * use a shared store (a bucket) instead.
 */
@injectable()
export class LocalUploadStore extends UploadStore {
  private readonly dir: string

  constructor(env: Env) {
    super()
    this.dir = resolve(
      process.cwd(),
      env.requireString('WABOT_UPLOADS_DIR', { default: DEFAULT_DIR }),
    )
  }

  async write(file: IUploadedFile, bytes: Buffer): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await writeFile(this.path(file.id, 'bin'), bytes)
    const stored: IStoredFile = { ...file, receivedAt: file.receivedAt.getTime() }
    await writeFile(this.path(file.id, 'json'), JSON.stringify(stored))
  }

  async stat(id: string): Promise<IUploadedFile | undefined> {
    if (!ID.test(id)) return undefined
    try {
      const stored: IStoredFile = JSON.parse(await readFile(this.path(id, 'json'), 'utf8'))
      return { ...stored, receivedAt: new Date(stored.receivedAt) }
    } catch {
      return undefined
    }
  }

  async read(id: string): Promise<Buffer | undefined> {
    if (!ID.test(id)) return undefined
    try {
      return await readFile(this.path(id, 'bin'))
    } catch {
      return undefined
    }
  }

  async delete(id: string): Promise<void> {
    if (!ID.test(id)) return
    await rm(this.path(id, 'bin'), { force: true })
    await rm(this.path(id, 'json'), { force: true })
  }

  async sweep(before: Date): Promise<number> {
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch {
      return 0
    }
    let deleted = 0
    for (const name of names) {
      if (!name.endsWith('.bin')) continue
      const id = name.slice(0, -4)
      const info = await stat(join(this.dir, name)).catch(() => undefined)
      if (info && info.mtime < before) {
        await this.delete(id)
        deleted++
      }
    }
    return deleted
  }

  private path(id: string, kind: 'bin' | 'json'): string {
    return join(this.dir, `${id}.${kind}`)
  }
}
