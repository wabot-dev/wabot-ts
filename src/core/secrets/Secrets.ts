import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

import { Env } from '@/core/env'
import { CustomError } from '@/core/error'
import { singleton } from '@/core/injection'
import { Secret } from './Secret'

const FORMAT = 'ws1'
/** Node also opens with a shorter tag, which is easier to guess, unless it is told. */
const WHOLE_TAG = { authTagLength: 16 }

interface IKey {
  /** Short id written in each sealed value: which key opens it. */
  id: string
  seal: Buffer
  sign: Buffer
}

export interface ISealOptions {
  /**
   * What the value belongs to, e.g. `sender:42`. The same context must be
   * given to open it, so a sealed value copied to another row does not open.
   */
  context?: string
}

/** A sealed value that does not open (500): `code` says why. */
export class SecretNotOpenedError extends CustomError {
  constructor(
    message: string,
    code: 'SECRET_NOT_SEALED' | 'SECRET_KEY_UNKNOWN' | 'SECRET_CHANGED',
  ) {
    super({ httpCode: 500, code, message })
    this.name = 'SecretNotOpenedError'
  }
}

/**
 * Keeps the app's secrets (an SMTP password, a customer's API key) in the
 * database without being readable there: AES-256-GCM with the key in
 * `WABOT_SECRETS_KEY` (32 bytes in base64: `openssl rand -base64 32`).
 *
 * Rotating the key: put the new one in `WABOT_SECRETS_KEY` and the old one
 * in `WABOT_SECRETS_KEYS` (comma-separated, opening only). Every sealed value
 * says which key sealed it, so both keep opening; `reseal` moves a value to
 * the new key, and once none is left the old key goes away.
 */
@singleton()
export class Secrets {
  /** Parsed once per value of the variables: a key set or changed later is picked up. */
  private keys: { source: string; current: IKey; all: Map<string, IKey> } | undefined

  constructor(private env: Env) {}

  /**
   * Throws (503, with a message for people) when there is no valid key.
   * Check it before asking someone for a password the app could not keep.
   */
  assertReady(): void {
    this.keyRing()
  }

  /** Whether a valid key is configured. */
  get ready(): boolean {
    try {
      this.keyRing()
      return true
    } catch {
      return false
    }
  }

  /** The value, encrypted: a string to store anywhere. */
  seal(value: string | Secret, options: ISealOptions = {}): string {
    const { current } = this.keyRing()
    const plain = value instanceof Secret ? value.reveal() : value
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', current.seal, iv, WHOLE_TAG)
    cipher.setAAD(aad(current.id, options.context))
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return [FORMAT, current.id, b64(iv), b64(cipher.getAuthTag()), b64(data)].join('.')
  }

  /**
   * The value back, as a {@link Secret}: nothing prints it, `reveal()` gives
   * it. Throws a {@link SecretNotOpenedError} when the value was not sealed
   * by these keys, was changed, or belongs to another context: whoever gave it
   * (a password, a token) has to give it again.
   */
  open(sealed: string, options: ISealOptions = {}): Secret {
    const parts = typeof sealed === 'string' ? sealed.split('.') : []
    const [format, keyId, iv, tag, data] = parts
    if (parts.length !== 5 || format !== FORMAT || !keyId || !iv || !tag || data === undefined) {
      throw new SecretNotOpenedError('Not a sealed secret', 'SECRET_NOT_SEALED')
    }
    const key = this.keyRing().all.get(keyId)
    if (!key) {
      throw new SecretNotOpenedError(
        `This secret was sealed with a key that is not configured (${keyId}): add it to WABOT_SECRETS_KEYS`,
        'SECRET_KEY_UNKNOWN',
      )
    }
    try {
      const ivBytes = Buffer.from(iv, 'base64url')
      const decipher = createDecipheriv('aes-256-gcm', key.seal, ivBytes, WHOLE_TAG)
      decipher.setAAD(aad(key.id, options.context))
      decipher.setAuthTag(Buffer.from(tag, 'base64url'))
      const plain = Buffer.concat([
        decipher.update(Buffer.from(data, 'base64url')),
        decipher.final(),
      ])
      return new Secret(plain.toString('utf8'))
    } catch {
      throw new SecretNotOpenedError(
        'This secret does not open: it was changed, or its context is another',
        'SECRET_CHANGED',
      )
    }
  }

  /** Whether `sealed` was sealed with an older key, so `reseal` would move it. */
  isStale(sealed: string): boolean {
    return sealed.split('.')[1] !== this.keyRing().current.id
  }

  /** The same value sealed with the current key (after a rotation). */
  reseal(sealed: string, options: ISealOptions = {}): string {
    return this.seal(this.open(sealed, options), options)
  }

  /**
   * A short signature of `value` for one purpose, for links that act without
   * a session (an unsubscribe link). Signed with the current key; verified
   * with any configured key.
   */
  sign(purpose: string, value: string): string {
    return signature(this.keyRing().current, purpose, value)
  }

  verify(purpose: string, value: string, given: string): boolean {
    if (typeof given !== 'string') return false
    const actual = Buffer.from(given)
    for (const key of this.keyRing().all.values()) {
      const expected = Buffer.from(signature(key, purpose, value))
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) return true
    }
    return false
  }

  private keyRing(): { current: IKey; all: Map<string, IKey> } {
    const raw = this.env.requireString('WABOT_SECRETS_KEY', { default: '' })
    const old = this.env.requireString('WABOT_SECRETS_KEYS', { default: '' })
    const source = `${raw}\n${old}`
    if (this.keys?.source === source) return this.keys
    const current = parseKey(raw)
    if (!current) {
      throw new CustomError({
        httpCode: 503,
        code: 'SECRETS_KEY_MISSING',
        message: 'WABOT_SECRETS_KEY is missing or is not 32 bytes in base64',
        humanMessage:
          'The app cannot keep passwords yet: the admin must set WABOT_SECRETS_KEY (32 bytes in base64, `openssl rand -base64 32`)',
      })
    }
    const all = new Map([[current.id, current]])
    for (const raw of old
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean)) {
      const key = parseKey(raw)
      if (!key) throw new Error('WABOT_SECRETS_KEYS: every key must be 32 bytes in base64')
      if (!all.has(key.id)) all.set(key.id, key)
    }
    this.keys = { source, current, all }
    return this.keys
  }
}

function parseKey(raw: string): IKey | undefined {
  const bytes = raw ? Buffer.from(raw, 'base64') : undefined
  if (!bytes || bytes.length !== 32) return undefined
  // One key, two uses: each gets its own derived key.
  const derive = (use: string) =>
    createHmac('sha256', bytes).update(`wabot-secrets:${use}`).digest()
  return {
    id: createHash('sha256').update(bytes).digest('base64url').slice(0, 8),
    seal: derive('seal'),
    sign: derive('sign'),
  }
}

function aad(keyId: string, context: string | undefined): Buffer {
  return Buffer.from(`${FORMAT}.${keyId}.${context ?? ''}`, 'utf8')
}

function signature(key: IKey, purpose: string, value: string): string {
  return createHmac('sha256', key.sign)
    .update(`${purpose}\u0000${value}`)
    .digest('base64url')
    .slice(0, 32)
}

function b64(bytes: Buffer): string {
  return bytes.toString('base64url')
}
