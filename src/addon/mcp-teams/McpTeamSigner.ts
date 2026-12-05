import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  type KeyObject,
} from 'node:crypto'
import jwt from 'jsonwebtoken'

import { singleton } from '@/core/injection'
import { McpTeamConfig } from './McpTeamConfig'

export interface IMcpTeamAccessTokenClaims {
  /** Member id. */
  sub: string
  /** The MCP server's resource URI. */
  aud: string
  client_id: string
  /** Space-separated permissions granted when it was issued (informational: checks use the current role). */
  scope: string
  /** The member's role on that server when it was issued. */
  role?: string
}

/** Access tokens live 15 minutes; the refresh token renews them. */
export const ACCESS_TOKEN_SECONDS = 15 * 60

/**
 * Signs and verifies the team's access tokens (ES256) with
 * `MCP_TEAMS_SIGNING_KEY`, and publishes its public half as a JWKS. The `kid`
 * is the key's RFC 7638 thumbprint, so rotating the key changes it.
 */
@singleton()
export class McpTeamSigner {
  readonly issuer: string
  readonly kid: string
  private readonly privateKey: KeyObject
  private readonly publicKey: KeyObject
  private readonly publicJwk: Record<string, string>

  constructor(config: McpTeamConfig) {
    let privateKey: KeyObject
    try {
      privateKey = createPrivateKey(config.signingKey)
    } catch {
      throw new Error('MCP_TEAMS_SIGNING_KEY is not a PEM private key')
    }
    const curve = privateKey.asymmetricKeyDetails?.namedCurve
    if (privateKey.asymmetricKeyType !== 'ec' || curve !== 'prime256v1') {
      throw new Error('MCP_TEAMS_SIGNING_KEY must be a P-256 (prime256v1) EC private key')
    }
    this.issuer = config.url
    this.privateKey = privateKey
    this.publicKey = createPublicKey(privateKey)
    const { kty, crv, x, y } = this.publicKey.export({ format: 'jwk' }) as Record<string, string>
    this.publicJwk = { kty: kty!, crv: crv!, x: x!, y: y! }
    // RFC 7638: the required members, in lexicographic order, no whitespace.
    this.kid = createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest('base64url')
  }

  /**
   * A 32-byte secret for `purpose` (the session cookie's HMAC), derived from
   * the signing key: rotating the key rotates it too.
   */
  deriveKey(purpose: string): Buffer {
    const material = this.privateKey.export({ type: 'pkcs8', format: 'der' })
    return Buffer.from(hkdfSync('sha256', material, 'wabot-mcp-teams', purpose, 32))
  }

  jwks(): { keys: Record<string, string>[] } {
    return { keys: [{ ...this.publicJwk, kid: this.kid, alg: 'ES256', use: 'sig' }] }
  }

  signAccessToken(
    claims: IMcpTeamAccessTokenClaims,
    expiresInSeconds = ACCESS_TOKEN_SECONDS,
  ): string {
    const { sub, aud, ...rest } = claims
    return jwt.sign(rest, this.privateKey, {
      algorithm: 'ES256',
      keyid: this.kid,
      issuer: this.issuer,
      subject: sub,
      audience: aud,
      expiresIn: expiresInSeconds,
    })
  }

  /** The claims of a valid token issued by this team for `audience`; throws otherwise. */
  verifyAccessToken(token: string, audience: string[]): IMcpTeamAccessTokenClaims {
    const payload = jwt.verify(token, this.publicKey, {
      algorithms: ['ES256'],
      issuer: this.issuer,
      audience: audience as [string, ...string[]],
      clockTolerance: 30,
    })
    if (typeof payload === 'string' || typeof payload.sub !== 'string') {
      throw new Error('The access token has no subject')
    }
    return payload as unknown as IMcpTeamAccessTokenClaims
  }
}
