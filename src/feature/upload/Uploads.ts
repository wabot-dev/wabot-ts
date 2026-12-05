import { randomUUID } from 'node:crypto'

import { Env } from '@/core/env'
import { CustomError } from '@/core/error'
import { injectable } from '@/core/injection'
import { Secrets } from '@/core/secrets'
import { publicUrl } from '@/feature/http/publicUrl'
import { type IUploadedFile, UploadStore } from './UploadStore'

const PURPOSE = 'wabot-upload'
/** The path of the app's upload route; the token follows. */
export const UPLOAD_ROUTE = '/_wabot/uploads'

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024
const DEFAULT_TTL_SECONDS = 15 * 60
/** A received file is kept this long if no tool deletes it. */
const RETENTION_MS = 24 * 3600_000
const SWEEP_EVERY_MS = 10 * 60_000

export interface ICreateUploadOptions {
  /** Who may read the file: the person asking (e.g. `McpTeammate.id`). */
  owner: string
  /** What it is for (`contacts-import`): it is read only for that. */
  purpose: string
  /** File extensions accepted, lower case with the dot (`['.xlsx', '.csv']`). Default: any. */
  accept?: string[]
  /** Default 10 MB. */
  maxBytes?: number
  /** How long the link works. Default 15 minutes. */
  ttlSeconds?: number
}

/** An upload link: one file, once, before it expires. */
export interface IUploadTicket {
  id: string
  /**
   * Where the file goes. `PUT` the bytes to it (`curl -T file "<url>"`: it
   * ends with `/`, so curl appends the file's name); opened in a browser it is
   * a page to pick the file; a widget sends it with `uploadFile`.
   */
  url: string
  expiresAt: Date
  accept: string[]
  maxBytes: number
}

/** What a link allows, signed into it: nothing is stored until the file arrives. */
export interface IUploadGrant {
  id: string
  owner: string
  purpose: string
  accept: string[]
  maxBytes: number
  expiresAt: number
}

export interface IUploadQuery {
  owner: string
  /** When given, a file uploaded for another purpose is not found. */
  purpose?: string
}

/** A link that does not work (with the HTTP status to answer). */
export class UploadRefusedError extends CustomError {
  constructor(httpCode: number, code: string, message: string) {
    super({ httpCode, code, message, humanMessage: message })
    this.name = 'UploadRefusedError'
  }
}

const sweptAt = new WeakMap<UploadStore, number>()

/**
 * Files people upload to the app, through a signed one-time link a tool
 * hands out: an agent with a terminal `PUT`s it, a person opens it in the
 * browser, a widget sends it from a drop zone. The link carries what it
 * allows (owner, purpose, types, size, expiry), signed with
 * `WABOT_SECRETS_KEY`; the file lands in the `UploadStore`.
 *
 * ```typescript
 * const ticket = await uploads.create({ owner: me.id, purpose: 'contacts-import', accept: ['.xlsx', '.csv'] })
 * // later, in another tool:
 * const { file, bytes } = await uploads.read(ticket.id, { owner: me.id, purpose: 'contacts-import' })
 * ```
 */
@injectable()
export class Uploads {
  constructor(
    private store: UploadStore,
    private secrets: Secrets,
    private env: Env,
  ) {}

  async create(options: ICreateUploadOptions): Promise<IUploadTicket> {
    if (!options.owner) throw new Error('Uploads.create: owner is required')
    if (!options.purpose) throw new Error('Uploads.create: purpose is required')
    this.secrets.assertReady()
    await this.sweep()
    const grant: IUploadGrant = {
      id: randomUUID(),
      owner: options.owner,
      purpose: options.purpose,
      accept: (options.accept ?? []).map(normalizeExtension),
      maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
      expiresAt: Date.now() + (options.ttlSeconds ?? DEFAULT_TTL_SECONDS) * 1000,
    }
    const direct = await this.store.directUrl?.(
      { id: grant.id, owner: grant.owner, purpose: grant.purpose },
      { maxBytes: grant.maxBytes, expiresAt: new Date(grant.expiresAt) },
    )
    return {
      id: grant.id,
      url: direct?.url ?? `${publicUrl(this.env)}${UPLOAD_ROUTE}/${this.sign(grant)}/`,
      expiresAt: new Date(grant.expiresAt),
      accept: grant.accept,
      maxBytes: grant.maxBytes,
    }
  }

  /** The file received for an upload, or undefined while nothing arrived (or it is someone else's). */
  async find(id: string, query: IUploadQuery): Promise<IUploadedFile | undefined> {
    const file = await this.store.stat(id)
    if (!file || file.owner !== query.owner) return undefined
    if (query.purpose && file.purpose !== query.purpose) return undefined
    return file
  }

  /** The file and its bytes. Throws a 404 for the model while nothing arrived. */
  async read(id: string, query: IUploadQuery): Promise<{ file: IUploadedFile; bytes: Buffer }> {
    const file = await this.find(id, query)
    const bytes = file ? await this.store.read(id) : undefined
    if (!file || !bytes) {
      throw new CustomError({
        httpCode: 404,
        code: 'UPLOAD_NOT_RECEIVED',
        message:
          'No file has arrived for this upload yet: the person uploads it with the link first ' +
          '(or the link expired: make a new one)',
      })
    }
    return { file, bytes }
  }

  async delete(id: string): Promise<void> {
    await this.store.delete(id)
  }

  /** What a link allows, or why it does not work. */
  grantOf(token: string): IUploadGrant {
    if (!this.secrets.ready) {
      throw new UploadRefusedError(
        503,
        'UPLOADS_NOT_READY',
        'Uploads are not set up on this server',
      )
    }
    const dot = token.lastIndexOf('.')
    const body = token.slice(0, dot)
    if (dot < 1 || !this.secrets.verify(PURPOSE, body, token.slice(dot + 1))) {
      throw new UploadRefusedError(403, 'UPLOAD_LINK_INVALID', 'This upload link is not valid')
    }
    let grant: IUploadGrant
    try {
      grant = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    } catch {
      throw new UploadRefusedError(403, 'UPLOAD_LINK_INVALID', 'This upload link is not valid')
    }
    if (grant.expiresAt < Date.now()) {
      throw new UploadRefusedError(
        410,
        'UPLOAD_LINK_EXPIRED',
        'This upload link expired: ask for a new one',
      )
    }
    return grant
  }

  /**
   * Keep the file sent to a link (the app's upload route calls it): once,
   * within its size, of an accepted type.
   */
  async receive(
    grant: IUploadGrant,
    input: { name?: string; contentType?: string; bytes: Buffer },
  ): Promise<IUploadedFile> {
    if (await this.store.stat(grant.id)) {
      throw new UploadRefusedError(
        409,
        'UPLOAD_LINK_USED',
        'A file was already uploaded with this link',
      )
    }
    if (input.bytes.length === 0) {
      throw new UploadRefusedError(400, 'UPLOAD_EMPTY', 'The file is empty')
    }
    if (input.bytes.length > grant.maxBytes) {
      throw new UploadRefusedError(
        413,
        'UPLOAD_TOO_LARGE',
        `The file is larger than ${megabytes(grant.maxBytes)}`,
      )
    }
    const name = fileName(input.name, input.bytes, grant.accept)
    const extension = extensionOf(name)
    if (grant.accept.length > 0 && !grant.accept.includes(extension)) {
      throw new UploadRefusedError(
        415,
        'UPLOAD_TYPE_NOT_ACCEPTED',
        `Only ${grant.accept.join(', ')} files are accepted`,
      )
    }
    if (ZIP_BASED.has(extension) && !isZip(input.bytes)) {
      throw new UploadRefusedError(
        415,
        'UPLOAD_TYPE_NOT_ACCEPTED',
        `This is not a ${extension} file`,
      )
    }
    const file: IUploadedFile = {
      id: grant.id,
      owner: grant.owner,
      purpose: grant.purpose,
      name,
      contentType: input.contentType || 'application/octet-stream',
      size: input.bytes.length,
      receivedAt: new Date(),
    }
    await this.store.write(file, input.bytes)
    return file
  }

  private sign(grant: IUploadGrant): string {
    const body = Buffer.from(JSON.stringify(grant), 'utf8').toString('base64url')
    return `${body}.${this.secrets.sign(PURPOSE, body)}`
  }

  /** Files nobody read go away after a day; checked now and then, when links are made. */
  private async sweep(): Promise<void> {
    const last = sweptAt.get(this.store) ?? 0
    if (Date.now() - last < SWEEP_EVERY_MS) return
    sweptAt.set(this.store, Date.now())
    await this.store.sweep(new Date(Date.now() - RETENTION_MS))
  }
}

/** Office files are zip archives: a renamed file of another kind is refused. */
const ZIP_BASED = new Set(['.xlsx', '.docx', '.pptx', '.zip'])

function isZip(bytes: Buffer): boolean {
  return (
    bytes.length > 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  )
}

function normalizeExtension(extension: string): string {
  const lower = extension.trim().toLowerCase()
  return lower.startsWith('.') ? lower : `.${lower}`
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/** The name sent, cleaned; without one, a name from what the bytes look like. */
function fileName(given: string | undefined, bytes: Buffer, accept: string[]): string {
  const clean = (given ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 200)
  if (clean && extensionOf(clean)) return clean
  const guess = isZip(bytes)
    ? accept.find((a) => ZIP_BASED.has(a))
    : looksLikeText(bytes)
      ? accept.find((a) => a === '.csv' || a === '.txt')
      : undefined
  return `${clean || 'archivo'}${guess ?? ''}`
}

function looksLikeText(bytes: Buffer): boolean {
  const sample = bytes.subarray(0, 4096)
  return !sample.includes(0)
}

function megabytes(bytes: number): string {
  return `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`
}
