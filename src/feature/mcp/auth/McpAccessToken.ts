/**
 * The validated access token of the current MCP request (OAuth servers
 * only). Registered in the per-request container: inject it to read the
 * caller's scopes or claims.
 */
export class McpAccessToken {
  /** Granted scopes, from the `scope` (space-separated) or `scp` claim. */
  readonly scopes: readonly string[]

  constructor(
    /** The bearer token as received. Never forward it to another service. */
    readonly token: string,
    readonly claims: Readonly<Record<string, unknown>>,
  ) {
    const scope = claims.scope ?? claims.scp
    this.scopes = Array.isArray(scope)
      ? scope.filter((s): s is string => typeof s === 'string')
      : typeof scope === 'string'
        ? scope.split(' ').filter(Boolean)
        : []
  }

  get issuer(): string | undefined {
    return typeof this.claims.iss === 'string' ? this.claims.iss : undefined
  }

  /** The user (or client, for client-credentials tokens) the token was issued to. */
  get subject(): string | undefined {
    return typeof this.claims.sub === 'string' ? this.claims.sub : undefined
  }

  /** The OAuth client that obtained the token (`client_id`, or `azp`). */
  get clientId(): string | undefined {
    const id = this.claims.client_id ?? this.claims.azp
    return typeof id === 'string' ? id : undefined
  }

  get expiresAt(): Date | undefined {
    return typeof this.claims.exp === 'number' ? new Date(this.claims.exp * 1000) : undefined
  }
}
