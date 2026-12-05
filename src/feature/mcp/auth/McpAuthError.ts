/** Quote a value for an auth-param (RFC 7235); drops characters a quoted-string cannot carry. */
function quoted(value: string): string {
  return `"${value.replace(/[\\"\r\n]/g, '')}"`
}

/**
 * A request refused by the OAuth resource server: `401` (no or invalid
 * token) or `403` (insufficient scope), with the `WWW-Authenticate`
 * challenge that tells the client how to get a good token.
 */
export class McpAuthError extends Error {
  constructor(
    readonly httpStatus: 401 | 403,
    message: string,
    readonly challenge: {
      resourceMetadata: string
      error?: 'invalid_token' | 'insufficient_scope'
      scopes?: readonly string[]
    },
  ) {
    super(message)
    this.name = 'McpAuthError'
  }

  get wwwAuthenticate(): string {
    const { resourceMetadata, error, scopes } = this.challenge
    const params = [
      ...(error ? [`error=${quoted(error)}`] : []),
      ...(scopes && scopes.length > 0 ? [`scope=${quoted(scopes.join(' '))}`] : []),
      `resource_metadata=${quoted(resourceMetadata)}`,
      ...(error ? [`error_description=${quoted(this.message)}`] : []),
    ]
    return `Bearer ${params.join(', ')}`
  }

  get error(): string {
    return this.challenge.error ?? 'invalid_request'
  }
}
