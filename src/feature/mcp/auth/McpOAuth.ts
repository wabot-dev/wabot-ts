import { type Request } from 'express'
import jwt from 'jsonwebtoken'
import { AuditActorResolver, setAuditActor } from '@/core/audit'
import { Auth } from '@/core/auth'
import { type DependencyContainer } from '@/core/injection'
import { type IMcpAuthorization, type IMcpProtectedResourceMetadata } from './IMcpAuthorization'
import { JwksKeyStore } from './JwksKeyStore'
import { McpAccessToken } from './McpAccessToken'
import { McpAuthError } from './McpAuthError'
import { type IMcpOAuthConfig, McpOAuthConfig } from './McpOAuthConfig'

const DEFAULT_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
]

const WELL_KNOWN = '/.well-known/oauth-protected-resource'

function isLocalhost(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
}

/**
 * The OAuth 2.1 resource server in front of one `@mcpServer`: publishes the
 * protected-resource metadata, validates bearer tokens (signature from the
 * authorization server's JWKS, issuer, audience, expiry) and checks scopes,
 * answering `401`/`403` with the challenge MCP clients follow to authorize.
 */
export class McpOAuth implements IMcpAuthorization {
  readonly config: IMcpOAuthConfig
  readonly metadata: IMcpProtectedResourceMetadata
  /** URL of the metadata document, sent in every challenge. */
  readonly resourceMetadataUrl: string
  /** Paths the metadata document is served at on this host. */
  readonly metadataPaths: string[]

  private readonly keys: JwksKeyStore
  private readonly audience: string[]
  private readonly algorithms: jwt.Algorithm[]

  constructor(
    overrides: true | Partial<IMcpOAuthConfig>,
    baseContainer: DependencyContainer,
    defaults: { resourceName: string; scopesSupported: string[]; mountPath: string },
  ) {
    const fromEnv = baseContainer.resolve(McpOAuthConfig)
    const merged = { ...fromEnv, ...(overrides === true ? {} : overrides) }
    if (!merged.resource) {
      throw new Error(
        'MCP OAuth: set the resource (MCP_OAUTH_RESOURCE), the canonical URI of the server',
      )
    }
    if (!merged.authorizationServers || merged.authorizationServers.length === 0) {
      throw new Error(
        'MCP OAuth: set at least one authorization server (MCP_OAUTH_AUTHORIZATION_SERVERS)',
      )
    }
    const resource = new URL(merged.resource)
    if (resource.protocol !== 'https:' && !isLocalhost(resource)) {
      throw new Error(`MCP OAuth: the resource must be an https URL (got ${merged.resource})`)
    }
    if (resource.hash) {
      throw new Error(`MCP OAuth: the resource must not have a fragment (got ${merged.resource})`)
    }
    this.config = merged as IMcpOAuthConfig

    const canonical = merged.resource
    this.audience = canonical.endsWith('/')
      ? [canonical, canonical.slice(0, -1)]
      : [canonical, `${canonical}/`]
    this.algorithms = (merged.algorithms ?? DEFAULT_ALGORITHMS) as jwt.Algorithm[]
    this.keys = new JwksKeyStore(merged.jwksUri)

    const resourcePath = resource.pathname.replace(/\/$/, '')
    this.resourceMetadataUrl = `${resource.origin}${WELL_KNOWN}${resourcePath}`
    const mountPath = defaults.mountPath.replace(/\/$/, '')
    this.metadataPaths = [...new Set([`${WELL_KNOWN}${resourcePath}`, `${WELL_KNOWN}${mountPath}`])]

    const scopesSupported = merged.scopesSupported ?? [
      ...new Set([...(merged.requiredScopes ?? []), ...defaults.scopesSupported]),
    ]
    this.metadata = {
      resource: canonical,
      authorization_servers: [...merged.authorizationServers],
      ...(scopesSupported.length > 0 ? { scopes_supported: scopesSupported } : {}),
      bearer_methods_supported: ['header'],
      resource_name: merged.resourceName ?? defaults.resourceName,
      ...(merged.resourceDocumentation
        ? { resource_documentation: merged.resourceDocumentation }
        : {}),
    }
  }

  private get requiredScopes(): readonly string[] {
    return this.config.requiredScopes ?? []
  }

  private satisfies(granted: readonly string[], required: string): boolean {
    return this.config.scopeSatisfies
      ? this.config.scopeSatisfies(granted, required)
      : granted.includes(required)
  }

  /**
   * Validate the request's bearer token, register it as `McpAccessToken`
   * and assign `Auth`. Throws `McpAuthError` (401/403) otherwise.
   */
  async authenticate(req: Request, container: DependencyContainer): Promise<McpAccessToken> {
    const header = req.get('authorization')
    const match = header ? /^Bearer +(\S+) *$/i.exec(header) : null
    if (!match) {
      throw new McpAuthError(
        401,
        header ? 'Malformed Authorization header' : 'Authorization required',
        {
          resourceMetadata: this.resourceMetadataUrl,
          scopes: this.requiredScopes,
          ...(header ? { error: 'invalid_token' as const } : {}),
        },
      )
    }
    const token = new McpAccessToken(match[1]!, await this.verify(match[1]!))
    this.assertScopes(token, this.requiredScopes)

    container.register(McpAccessToken, { useValue: token })
    const authInfo = this.config.authInfo ? this.config.authInfo(token) : { ...token.claims }
    container.resolve<Auth<any>>(Auth).assign(authInfo as any)
    setAuditActor(container.resolve(AuditActorResolver).fromAuth(authInfo))
    return token
  }

  assertAllowed(container: DependencyContainer, scopes: readonly string[]): void {
    const token = container.isRegistered(McpAccessToken)
      ? container.resolve(McpAccessToken)
      : undefined
    this.assertScopes(token, scopes)
  }

  /** Throw `403 insufficient_scope` unless `token` has every scope in `required`. */
  assertScopes(token: McpAccessToken | undefined, required: readonly string[]): void {
    const granted = token?.scopes ?? []
    if (required.every((scope) => this.satisfies(granted, scope))) return
    // Challenge with every scope the operation needs, in one go.
    const scopes = [...new Set([...this.requiredScopes, ...required])]
    throw new McpAuthError(403, 'The access token lacks a scope this operation requires', {
      resourceMetadata: this.resourceMetadataUrl,
      error: 'insufficient_scope',
      scopes,
    })
  }

  private invalid(message: string): McpAuthError {
    return new McpAuthError(401, message, {
      resourceMetadata: this.resourceMetadataUrl,
      error: 'invalid_token',
      scopes: this.requiredScopes,
    })
  }

  private async verify(token: string): Promise<Record<string, unknown>> {
    if (this.config.verifyToken) {
      try {
        return await this.config.verifyToken(token)
      } catch (err) {
        throw this.invalid(err instanceof Error ? err.message : 'Invalid token')
      }
    }

    const decoded = jwt.decode(token, { complete: true })
    if (!decoded || typeof decoded.payload === 'string') {
      throw this.invalid('The access token is not a JWT')
    }
    const { alg, kid } = decoded.header
    if (!this.algorithms.includes(alg as jwt.Algorithm)) {
      throw this.invalid(`Unsupported token algorithm ${alg}`)
    }
    const issuer = decoded.payload.iss
    if (typeof issuer !== 'string' || !this.config.authorizationServers.includes(issuer)) {
      throw this.invalid('The access token was not issued by a trusted authorization server')
    }

    let keys
    try {
      keys = await this.keys.keysFor(issuer, kid)
    } catch (err) {
      // The AS is unreachable or misconfigured: the server's problem, but the
      // token cannot be accepted. Logged by the transport as a refusal.
      throw this.invalid(
        `Could not load the authorization server's signing keys: ${err instanceof Error ? err.message : err}`,
      )
    }
    if (keys.length === 0) {
      throw this.invalid('Unknown token signing key')
    }

    let lastError: unknown
    for (const key of keys) {
      try {
        const payload = jwt.verify(token, key, {
          algorithms: this.algorithms,
          audience: this.audience as [string, ...string[]],
          issuer,
          clockTolerance: this.config.clockToleranceSeconds ?? 30,
        })
        return payload as Record<string, unknown>
      } catch (err) {
        lastError = err
        // A wrong audience or an expired token fails the same way with every key.
        if (!(err instanceof jwt.JsonWebTokenError) || err.message !== 'invalid signature') break
      }
    }
    throw this.invalid(
      lastError instanceof Error
        ? `Invalid access token: ${lastError.message}`
        : 'Invalid access token',
    )
  }
}
