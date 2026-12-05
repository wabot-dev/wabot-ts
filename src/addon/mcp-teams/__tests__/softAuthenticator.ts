// A software WebAuthn authenticator for tests: ES256 keys, "none" attestation,
// discoverable credentials. Enough to drive the passkey ceremonies end to end.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'

function head(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value])
  if (value < 256) return Buffer.from([(major << 5) | 24, value])
  if (value < 65536) return Buffer.from([(major << 5) | 25, value >> 8, value & 255])
  const b = Buffer.alloc(5)
  b[0] = (major << 5) | 26
  b.writeUInt32BE(value, 1)
  return b
}

type Cbor = number | string | Buffer | Map<Cbor, Cbor> | { [key: string]: Cbor }

function cbor(value: Cbor): Buffer {
  if (typeof value === 'number') {
    return value >= 0 ? head(0, value) : head(1, -1 - value)
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8')
    return Buffer.concat([head(3, bytes.length), bytes])
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value])
  const entries = value instanceof Map ? [...value.entries()] : Object.entries(value)
  return Buffer.concat([
    head(5, entries.length),
    ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)]),
  ])
}

const b64 = (data: Buffer) => data.toString('base64url')

interface ICredential {
  id: Buffer
  privateKey: KeyObject
  userHandle: string
  rpId: string
  counter: number
}

export class SoftAuthenticator {
  private readonly credentials: ICredential[] = []

  /** `origin` may be a function, for tests that know it only once the server listens. */
  constructor(private readonly originOf: string | (() => string)) {}

  private get origin(): string {
    return typeof this.originOf === 'function' ? this.originOf() : this.originOf
  }

  /** navigator.credentials.create() with the JSON options the server sent. */
  create(options: any): any {
    const rpId: string = options.rp.id
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
    const id = randomBytes(16)
    this.credentials.push({ id, privateKey, userHandle: options.user.id, rpId, counter: 0 })
    const coseKey = new Map<Cbor, Cbor>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x, 'base64url')],
      [-3, Buffer.from(jwk.y, 'base64url')],
    ])
    const lengthBytes = Buffer.alloc(2)
    lengthBytes.writeUInt16BE(id.length)
    const authData = Buffer.concat([
      createHash('sha256').update(rpId).digest(),
      Buffer.from([0x45]), // user present + verified + attested credential data
      Buffer.alloc(4),
      Buffer.alloc(16), // aaguid
      lengthBytes,
      id,
      cbor(coseKey),
    ])
    const clientData = Buffer.from(
      JSON.stringify({
        type: 'webauthn.create',
        challenge: options.challenge,
        origin: this.origin,
      }),
    )
    return {
      id: b64(id),
      rawId: b64(id),
      type: 'public-key',
      response: {
        clientDataJSON: b64(clientData),
        attestationObject: b64(cbor({ fmt: 'none', attStmt: {}, authData })),
        transports: ['internal'],
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    }
  }

  /** navigator.credentials.get(): signs with this authenticator's credential for the RP. */
  get(options: any, which = 0): any {
    const credential = this.credentials.filter((c) => c.rpId === options.rpId)[which]
    if (!credential) throw new Error('No credential for this relying party')
    credential.counter++
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(credential.counter)
    const authData = Buffer.concat([
      createHash('sha256').update(credential.rpId).digest(),
      Buffer.from([0x05]),
      counter,
    ])
    const clientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: this.origin }),
    )
    const signature = sign(
      'sha256',
      Buffer.concat([authData, createHash('sha256').update(clientData).digest()]),
      credential.privateKey,
    )
    return {
      id: b64(credential.id),
      rawId: b64(credential.id),
      type: 'public-key',
      response: {
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authData),
        signature: b64(signature),
        userHandle: credential.userHandle,
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    }
  }
}
