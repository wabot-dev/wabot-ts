/** A file someone uploaded through an upload link. */
export interface IUploadedFile {
  id: string
  /** Who may read it (the `owner` given when the link was made). */
  owner: string
  /** What it is for (`purpose` of the link): a file is read only for that. */
  purpose: string
  /** The file's name, as sent; `archivo.<ext>` when none was. */
  name: string
  contentType: string
  size: number
  receivedAt: Date
}

/**
 * Where uploaded files are kept. The app's upload route writes what it
 * receives; tools read it. `run()` registers `LocalUploadStore` (the app's
 * disk); swap it for another (a bucket) by registering your own before:
 * `container.register(UploadStore, { useClass: MyStore })`.
 *
 * A store whose clients upload straight to it (a bucket with presigned URLs)
 * implements `directUrl`, and the link points there instead of the app.
 */
export class UploadStore {
  /** Keep a file the app received. */
  async write(_file: IUploadedFile, _bytes: Buffer): Promise<void> {
    notConfigured()
  }

  /** What is known about a file, or undefined when nothing was received. */
  async stat(_id: string): Promise<IUploadedFile | undefined> {
    notConfigured()
  }

  async read(_id: string): Promise<Buffer | undefined> {
    notConfigured()
  }

  async delete(_id: string): Promise<void> {
    notConfigured()
  }

  /** Delete the files received before `before`; returns how many. */
  async sweep(_before: Date): Promise<number> {
    notConfigured()
  }

  /**
   * For stores clients upload to directly: where to send the bytes for this
   * file (a presigned URL), with the method and headers to use. Undefined:
   * the client sends them to the app's own upload route.
   */
  directUrl?(
    file: Pick<IUploadedFile, 'id' | 'owner' | 'purpose'>,
    limits: { maxBytes: number; expiresAt: Date },
  ): Promise<{ url: string; method: 'PUT'; headers?: Record<string, string> }>
}

function notConfigured(): never {
  throw new Error(
    'No UploadStore is registered. run() registers LocalUploadStore; without run(), register ' +
      'one: container.register(UploadStore, { useClass: LocalUploadStore })',
  )
}
