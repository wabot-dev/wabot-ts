import { injectable } from '@/core/injection'
import { RecordingStore } from '@/feature/voice-call'

/** The recorded calls in memory: tests, and runs that must leave nothing on disk. */
@injectable()
export class MemoryRecordingStore extends RecordingStore {
  private files = new Map<string, Buffer[]>()

  async write(id: string, audio: AsyncIterable<Buffer>): Promise<void> {
    const pieces: Buffer[] = []
    this.files.set(id, pieces)
    for await (const piece of audio) pieces.push(piece)
  }

  async read(id: string): Promise<Buffer | undefined> {
    const pieces = this.files.get(id)
    return pieces && Buffer.concat(pieces)
  }

  async delete(id: string): Promise<void> {
    this.files.delete(id)
  }
}
