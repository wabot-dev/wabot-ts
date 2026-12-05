import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { TeamOAuthError } from '../errors'
import { isAllowedRedirectUri, parseUrl, randomToken } from '../util'
import { ClientMetadataFetcher } from './ClientMetadataFetcher'
import { TeamClient, TeamClientRepository } from './TeamClient'

const logger = new Logger('wabot:mcp-teams')

const METADATA_MIN_SECONDS = 5 * 60
const METADATA_DEFAULT_SECONDS = 60 * 60
const METADATA_MAX_SECONDS = 24 * 60 * 60
const MAX_REDIRECT_URIS = 10

function optionalString(value: unknown, field: string, max = 200): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length > max) {
    throw new TeamOAuthError('invalid_client_metadata', `${field} must be a string`)
  }
  return value
}

function optionalHttpsUrl(value: unknown, field: string): string | undefined {
  const text = optionalString(value, field, 2000)
  if (text === undefined) return undefined
  if (parseUrl(text)?.protocol !== 'https:') {
    throw new TeamOAuthError('invalid_client_metadata', `${field} must be an https URL`)
  }
  return text
}

function redirectUris(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_REDIRECT_URIS ||
    value.some((uri) => typeof uri !== 'string')
  ) {
    throw new TeamOAuthError('invalid_redirect_uri', 'redirect_uris must list 1 to 10 URIs')
  }
  const invalid = value.find((uri: string) => !isAllowedRedirectUri(uri))
  if (invalid) {
    throw new TeamOAuthError(
      'invalid_redirect_uri',
      `${invalid}: redirect URIs must be https, or http on localhost/127.0.0.1/[::1]`,
    )
  }
  return value
}

function publicClientOnly(metadata: Record<string, unknown>): void {
  const method = metadata.token_endpoint_auth_method
  if (method !== undefined && method !== 'none') {
    throw new TeamOAuthError(
      'invalid_client_metadata',
      "Only public clients are supported: token_endpoint_auth_method must be 'none'",
    )
  }
  // A client may support more than this server does (claude.ai lists the JWT bearer grant too):
  // what matters is that it can do the code flow. The token endpoint answers only the grants
  // this server supports.
  const grants = metadata.grant_types
  if (grants !== undefined && (!Array.isArray(grants) || !grants.includes('authorization_code'))) {
    throw new TeamOAuthError(
      'invalid_client_metadata',
      'grant_types must include authorization_code',
    )
  }
  const responses = metadata.response_types
  if (responses !== undefined && (!Array.isArray(responses) || !responses.includes('code'))) {
    throw new TeamOAuthError('invalid_client_metadata', "response_types must include 'code'")
  }
}

/**
 * A Client ID Metadata Document URL: https, with a path, without credentials,
 * fragment or dot segments.
 */
export function isClientMetadataUrl(clientId: string): boolean {
  if (!clientId.startsWith('https://')) return false
  const url = parseUrl(clientId)
  if (!url || url.username || url.password || url.hash || url.pathname === '/') return false
  return !clientId
    .split('?')[0]!
    .split('/')
    .some((segment) => segment === '.' || segment === '..')
}

/** The team's OAuth clients: registered with DCR or identified by a metadata document URL. */
@injectable()
export class TeamClients {
  constructor(
    private readonly clients: TeamClientRepository,
    private readonly fetcher: ClientMetadataFetcher,
  ) {}

  /** RFC 7591 registration of a public client. */
  async register(body: unknown, from: string | undefined): Promise<Record<string, unknown>> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new TeamOAuthError('invalid_client_metadata', 'Send the client metadata as JSON')
    }
    const metadata = body as Record<string, unknown>
    publicClientOnly(metadata)
    const client = new TeamClient({
      clientId: `tc_${randomToken(18)}`,
      kind: 'registered',
      name: optionalString(metadata.client_name, 'client_name'),
      uri: optionalHttpsUrl(metadata.client_uri, 'client_uri'),
      logoUri: optionalHttpsUrl(metadata.logo_uri, 'logo_uri'),
      redirectUris: redirectUris(metadata.redirect_uris),
      registeredFrom: from,
    })
    await this.clients.create(client)
    return {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      ...(client.name ? { client_name: client.name } : {}),
      ...(client.uri ? { client_uri: client.uri } : {}),
      ...(client.logoUri ? { logo_uri: client.logoUri } : {}),
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }
  }

  /** The client behind `clientId`, downloading (or refreshing) its metadata document if it is a URL. */
  async resolve(clientId: string): Promise<TeamClient | undefined> {
    if (!clientId) return undefined
    const stored = await this.clients.findOneByClientId(clientId)
    if (stored?.isFresh()) return stored
    if (!isClientMetadataUrl(clientId)) return stored ?? undefined

    let fetched
    try {
      fetched = await this.fetcher.fetch(new URL(clientId))
    } catch (err) {
      logger.warn(`Client metadata ${clientId} could not be fetched: ${(err as Error).message}`)
      return undefined
    }
    const document = fetched.document as Record<string, unknown>
    let data
    try {
      if (!document || typeof document !== 'object' || document.client_id !== clientId) {
        throw new TeamOAuthError('invalid_client_metadata', 'client_id does not match its URL')
      }
      if ('client_secret' in document) {
        throw new TeamOAuthError('invalid_client_metadata', 'a public client has no secret')
      }
      publicClientOnly(document)
      const seconds = Math.min(
        METADATA_MAX_SECONDS,
        Math.max(METADATA_MIN_SECONDS, fetched.maxAge ?? METADATA_DEFAULT_SECONDS),
      )
      data = {
        name: optionalString(document.client_name, 'client_name'),
        uri: optionalHttpsUrl(document.client_uri, 'client_uri'),
        logoUri: optionalHttpsUrl(document.logo_uri, 'logo_uri'),
        redirectUris: redirectUris(document.redirect_uris),
        expiresAt: Date.now() + seconds * 1000,
      }
    } catch (err) {
      logger.warn(`Client metadata ${clientId} is not valid: ${(err as Error).message}`)
      return undefined
    }
    if (stored) {
      stored.refresh(data)
      await this.clients.update(stored)
      return stored
    }
    const client = new TeamClient({ clientId, kind: 'metadata', ...data })
    await this.clients.create(client)
    return client
  }
}
