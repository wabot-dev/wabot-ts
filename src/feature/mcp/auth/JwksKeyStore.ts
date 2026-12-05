import { createPublicKey, type JsonWebKey, type KeyObject } from 'node:crypto'
import { Logger } from '@/core/logger'

/** Keys are refetched at least this often, so rotated-out keys stop working. */
const MAX_AGE_MS = 10 * 60 * 1000
/** An unknown `kid` refetches the JWKS at most this often (a bad token cannot hammer the AS). */
const MIN_REFRESH_INTERVAL_MS = 30 * 1000
const FETCH_TIMEOUT_MS = 5000

interface IKeySet {
  keys: { kid?: string; key: KeyObject }[]
  fetchedAt: number
}

const logger = new Logger('wabot:mcp:oauth')

async function fetchJson(url: string): Promise<any> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`GET ${url} answered HTTP ${response.status}`)
  }
  return response.json()
}

/**
 * Well-known metadata URLs of an issuer, in the order MCP clients probe them
 * (RFC 8414 with path insertion, then OpenID Connect Discovery).
 */
export function authorizationServerMetadataUrls(issuer: string): string[] {
  const url = new URL(issuer)
  const path = url.pathname.replace(/\/$/, '')
  const origin = url.origin
  return path
    ? [
        `${origin}/.well-known/oauth-authorization-server${path}`,
        `${origin}/.well-known/openid-configuration${path}`,
        `${origin}${path}/.well-known/openid-configuration`,
      ]
    : [
        `${origin}/.well-known/oauth-authorization-server`,
        `${origin}/.well-known/openid-configuration`,
      ]
}

/**
 * Public signing keys of the authorization servers, fetched from their JWKS
 * and cached. The JWKS URL comes from the configuration or from each issuer's
 * metadata document (whose `issuer` must match exactly).
 */
export class JwksKeyStore {
  private readonly jwksUris = new Map<string, Promise<string>>()
  private readonly sets = new Map<string, IKeySet>()
  private readonly inflight = new Map<string, Promise<IKeySet>>()

  constructor(private readonly configuredJwksUri?: string) {}

  /**
   * Candidate keys for a token of `issuer`: the one with `kid`, or every key
   * when the token names none. An unknown `kid` refetches the set once
   * (rotation), within the refresh interval.
   */
  async keysFor(issuer: string, kid: string | undefined): Promise<KeyObject[]> {
    const jwksUri = await this.jwksUri(issuer)
    let set = await this.keySet(jwksUri, false)
    let keys = this.pick(set, kid)
    if (keys.length === 0 && Date.now() - set.fetchedAt >= MIN_REFRESH_INTERVAL_MS) {
      set = await this.keySet(jwksUri, true)
      keys = this.pick(set, kid)
    }
    return keys
  }

  private pick(set: IKeySet, kid: string | undefined): KeyObject[] {
    return set.keys.filter((k) => kid === undefined || k.kid === kid).map((k) => k.key)
  }

  private jwksUri(issuer: string): Promise<string> {
    if (this.configuredJwksUri) return Promise.resolve(this.configuredJwksUri)
    let pending = this.jwksUris.get(issuer)
    if (!pending) {
      pending = this.discover(issuer)
      this.jwksUris.set(issuer, pending)
      // A failed discovery is retried by the next request.
      pending.catch(() => this.jwksUris.delete(issuer))
    }
    return pending
  }

  private async discover(issuer: string): Promise<string> {
    const failures: string[] = []
    for (const url of authorizationServerMetadataUrls(issuer)) {
      try {
        const metadata = await fetchJson(url)
        if (metadata?.issuer !== issuer) {
          failures.push(`${url}: issuer '${metadata?.issuer}' is not '${issuer}'`)
          continue
        }
        if (typeof metadata.jwks_uri !== 'string') {
          failures.push(`${url}: no jwks_uri`)
          continue
        }
        return metadata.jwks_uri
      } catch (err) {
        failures.push(`${url}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    throw new Error(`No usable authorization server metadata for ${issuer}: ${failures.join('; ')}`)
  }

  private async keySet(jwksUri: string, force: boolean): Promise<IKeySet> {
    const cached = this.sets.get(jwksUri)
    if (cached && !force && Date.now() - cached.fetchedAt < MAX_AGE_MS) {
      return cached
    }
    let pending = this.inflight.get(jwksUri)
    if (!pending) {
      pending = this.load(jwksUri).finally(() => this.inflight.delete(jwksUri))
      this.inflight.set(jwksUri, pending)
    }
    try {
      const set = await pending
      this.sets.set(jwksUri, set)
      return set
    } catch (err) {
      // Keep serving the last good keys if the AS is briefly unreachable.
      if (cached) {
        logger.warn(`Could not refresh JWKS ${jwksUri}; using cached keys`, { err })
        return cached
      }
      throw err
    }
  }

  private async load(jwksUri: string): Promise<IKeySet> {
    const body = await fetchJson(jwksUri)
    const jwks: (JsonWebKey & { kid?: string; use?: string })[] = Array.isArray(body?.keys)
      ? body.keys
      : []
    const keys: IKeySet['keys'] = []
    for (const jwk of jwks) {
      if (jwk.use && jwk.use !== 'sig') continue
      try {
        keys.push({ kid: jwk.kid, key: createPublicKey({ key: jwk, format: 'jwk' }) })
      } catch {
        logger.warn(`Skipping an unusable key in ${jwksUri}`, { kid: jwk.kid, kty: jwk.kty })
      }
    }
    return { keys, fetchedAt: Date.now() }
  }
}
