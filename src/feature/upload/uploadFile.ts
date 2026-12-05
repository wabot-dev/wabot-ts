export interface IUploadFileOptions {
  /** Called as the bytes go out, with the share sent (0 to 1). */
  onProgress?: (share: number) => void
  signal?: AbortSignal
}

export interface IUploadFileResult {
  name: string
  size: number
}

/** Why a file did not upload: `code` is the server's (`UPLOAD_TOO_LARGE`, `UPLOAD_LINK_EXPIRED`, …). */
export class UploadFileError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'UploadFileError'
  }
}

/**
 * Send a file the person picked or dropped to an upload link (the `url` a
 * tool got from `Uploads.create`), from a widget or an island. A widget needs
 * `defineWidget(View, { uploads: true })`, so the host lets it reach the app.
 *
 * ```tsx
 * const done = await uploadFile(ticket.url, file, { onProgress: setShare })
 * ```
 */
export function uploadFile(
  url: string,
  file: File | Blob,
  options: IUploadFileOptions = {},
): Promise<IUploadFileResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    const name = 'name' in file ? file.name : ''
    if (name) xhr.setRequestHeader('X-File-Name', encodeURIComponent(name))
    if (file.type) xhr.setRequestHeader('Content-Type', file.type)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) options.onProgress?.(event.loaded / event.total)
    }
    xhr.onload = () => {
      let body: {
        received?: boolean
        name?: string
        size?: number
        code?: string
        error?: string
      } = {}
      try {
        body = JSON.parse(xhr.responseText)
      } catch {}
      if (xhr.status === 200 && body.received) {
        options.onProgress?.(1)
        resolve({ name: body.name ?? name, size: body.size ?? file.size })
      } else {
        reject(
          new UploadFileError(
            body.error ?? `Upload failed (${xhr.status})`,
            body.code ?? 'UPLOAD_FAILED',
            xhr.status,
          ),
        )
      }
    }
    xhr.onerror = () =>
      reject(new UploadFileError('The app could not be reached', 'UPLOAD_NETWORK', 0))
    xhr.onabort = () => reject(new UploadFileError('Upload cancelled', 'UPLOAD_ABORTED', 0))
    options.signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(file)
  })
}
