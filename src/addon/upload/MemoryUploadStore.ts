import { injectable } from '@/core/injection'
import { type IUploadedFile, UploadStore } from '@/feature/upload/UploadStore'

/** Uploaded files in memory: tests, and runs that must leave nothing on disk. */
@injectable()
export class MemoryUploadStore extends UploadStore {
  private files = new Map<string, { file: IUploadedFile; bytes: Buffer }>()

  async write(file: IUploadedFile, bytes: Buffer): Promise<void> {
    this.files.set(file.id, { file, bytes })
  }

  async stat(id: string): Promise<IUploadedFile | undefined> {
    return this.files.get(id)?.file
  }

  async read(id: string): Promise<Buffer | undefined> {
    return this.files.get(id)?.bytes
  }

  async delete(id: string): Promise<void> {
    this.files.delete(id)
  }

  async sweep(before: Date): Promise<number> {
    let deleted = 0
    for (const [id, { file }] of this.files) {
      if (file.receivedAt < before) {
        this.files.delete(id)
        deleted++
      }
    }
    return deleted
  }
}
