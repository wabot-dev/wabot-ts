/**
 * Where the audio of the recorded calls is kept. `run()` registers
 * `LocalRecordingStore` (the app's disk); swap it for another (a bucket) by
 * registering your own before:
 * `container.register(RecordingStore, { useClass: MyStore })`.
 */
export class RecordingStore {
  /**
   * Keep a WAV file, that comes while the call goes on: a piece each second.
   * Resolves when all of it is kept. The length is not in its header yet;
   * `CallRecordings` puts it when it is read.
   */
  async write(_id: string, _audio: AsyncIterable<Buffer>): Promise<void> {
    notConfigured()
  }

  /** The file, or what there is of it if the call goes on. `undefined` if there is none. */
  async read(_id: string): Promise<Buffer | undefined> {
    notConfigured()
  }

  /** Does nothing if there is none. */
  async delete(_id: string): Promise<void> {
    notConfigured()
  }
}

function notConfigured(): never {
  throw new Error(
    'No RecordingStore is registered. run() registers LocalRecordingStore; without run(), ' +
      'register one: container.register(RecordingStore, { useClass: LocalRecordingStore })',
  )
}
