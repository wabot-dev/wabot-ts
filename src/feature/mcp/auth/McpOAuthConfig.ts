import { Env } from '@/core/env'
import { singleton } from '@/core/injection'
import { type McpAccessToken } from './McpAccessToken'

/**
 * OAuth 2.1 resource-server settings of an `@mcpServer` (MCP authorization,
 * RFC 9728). The server validates access tokens issued by the listed
 * authorization servers; it never issues them.
 */
export interface IMcpOAuthConfig {
  /**
   * Canonical URI of this MCP server, e.g. `https://mcp.example.com/mcp`:
   * the audience tokens must be issued for (RFC 8707), and the `resource` of
   * the protected-resource metadata. Env: `MCP_OAUTH_RESOURCE`.
   */
  resource: string
  /**
   * Issuer identifiers of the authorization servers whose tokens are
   * accepted (exact `iss` values). Env: `MCP_OAUTH_AUTHORIZATION_SERVERS`,
   * comma-separated.
   */
  authorizationServers: string[]
  /** Scopes every request needs. Env: `MCP_OAUTH_REQUIRED_SCOPES`, space- or comma-separated. */
  requiredScopes?: string[]
  /** Scopes advertised in the metadata. Default: the required scopes plus every `@mcpScopes`. */
  scopesSupported?: string[]
  /**
   * JWKS with the signing keys. Default: the `jwks_uri` of each
   * authorization server's metadata (RFC 8414 / OpenID discovery).
   * Env: `MCP_OAUTH_JWKS_URI`.
   */
  jwksUri?: string
  /** Accepted JWS algorithms. Default: RS*, PS*, ES* (asymmetric only). */
  algorithms?: string[]
  /** Leeway for `exp`/`nbf`, in seconds. Default 30. */
  clockToleranceSeconds?: number
  /** `resource_name` in the metadata. Default: the server's title or name. */
  resourceName?: string
  /** `resource_documentation` URL in the metadata. */
  resourceDocumentation?: string
  /**
   * Whether `granted` satisfies `required`. Default: exact match. Override
   * for scope hierarchies (`orders` implying `orders:read`).
   */
  scopeSatisfies?: (granted: readonly string[], required: string) => boolean
  /**
   * Replace JWT validation, e.g. for opaque tokens checked by introspection
   * (RFC 7662). Return the token's claims; throw to reject it. The audience
   * check is then yours to do.
   */
  verifyToken?: (token: string) => Promise<Record<string, unknown>>
  /** What `Auth` holds for the request. Default: the token's claims. */
  authInfo?: (token: McpAccessToken) => object
}

function list(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * Defaults for `@mcpServer({ oauth })`, read from the environment. Fields
 * set on the decorator win. Register your own instance to configure it in
 * code (tests do).
 */
@singleton()
export class McpOAuthConfig implements Partial<IMcpOAuthConfig> {
  resource?: string
  authorizationServers?: string[]
  requiredScopes?: string[]
  jwksUri?: string

  constructor(env: Env) {
    const resource = env.requireString('MCP_OAUTH_RESOURCE', { default: '' })
    const servers = list(env.requireString('MCP_OAUTH_AUTHORIZATION_SERVERS', { default: '' }))
    const scopes = list(env.requireString('MCP_OAUTH_REQUIRED_SCOPES', { default: '' }))
    const jwksUri = env.requireString('MCP_OAUTH_JWKS_URI', { default: '' })
    if (resource) this.resource = resource
    if (servers.length > 0) this.authorizationServers = servers
    if (scopes.length > 0) this.requiredScopes = scopes
    if (jwksUri) this.jwksUri = jwksUri
  }
}
