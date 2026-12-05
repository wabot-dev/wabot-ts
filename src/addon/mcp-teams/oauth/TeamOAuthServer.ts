import { injectable } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Logger } from '@/core/logger'
import { McpTeamError, type McpTeamErrorCode, TeamOAuthError } from '../errors'
import { McpTeamRegistry, type IMcpTeamServer } from '../McpTeamRegistry'
import { ACCESS_TOKEN_SECONDS, McpTeamSigner } from '../McpTeamSigner'
import { TeamMemberRepository } from '../members/TeamMemberRepository'
import { TeamPages } from '../pages/TeamPages'
import { type ITeamSession } from '../session/TeamSessions'
import { TeamAccess, type ITeamAccess } from '../TeamAccess'
import { matchesRedirectUri, pkceChallenge, randomToken, safeEqual, sha256 } from '../util'
import { type TeamClient } from './TeamClient'
import { TeamClients } from './TeamClients'
import {
  AUTHORIZATION_REQUEST_SECONDS,
  TeamAuthorization,
  TeamAuthorizationRepository,
} from './TeamAuthorization'
import { TeamGrant, TeamGrantRepository } from './TeamGrant'
import { TeamRefreshToken, TeamRefreshTokenRepository } from './TeamRefreshToken'

const logger = new Logger('wabot:mcp-teams')
const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/
const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/

export interface ITokenResponse {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

/** What the login and consent pages show about a pending request. */
export interface IAuthorizationRequestInfo {
  /** The handle the pages pass back (`?request=`). */
  id: string
  client: {
    id: string
    name?: string
    uri?: string
    logoUri?: string
    /** Where the person goes back to: show it, so a look-alike client is noticed. */
    redirectUri: string
    redirectHost: string
  }
  server: { name: string; title?: string; resource: string }
  /** Ways to sign in that this server accepts. */
  sources: string[]
  /** The scopes the token will carry. */
  scopes: string[]
}

function param(source: Record<string, unknown>, name: string): string | undefined {
  const value = source[name]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * The team's OAuth 2.1 authorization server: `/authorize` (PKCE S256 and
 * `resource` required), the consent decision, and `/token` with single-use
 * codes and rotating refresh tokens with reuse detection.
 */
@injectable()
export class TeamOAuthServer {
  constructor(
    private readonly registry: McpTeamRegistry,
    private readonly clients: TeamClients,
    private readonly authorizations: TeamAuthorizationRepository,
    private readonly grants: TeamGrantRepository,
    private readonly refreshTokens: TeamRefreshTokenRepository,
    private readonly members: TeamMemberRepository,
    private readonly access: TeamAccess,
    private readonly signer: McpTeamSigner,
    private readonly pages: TeamPages,
    private readonly locker: Locker,
  ) {}

  errorPage(code: McpTeamErrorCode): string {
    return this.pages.url('error', { error: code })
  }

  /** The client's redirect with an error (RFC 6749 §4.1.2.1), carrying `state` and `iss`. */
  private clientError(
    redirectUri: string,
    state: string | undefined,
    error: string,
    description: string,
  ) {
    const url = new URL(redirectUri)
    url.searchParams.set('error', error)
    url.searchParams.set('error_description', description)
    if (state !== undefined) url.searchParams.set('state', state)
    url.searchParams.set('iss', this.signer.issuer)
    return url.toString()
  }

  /**
   * `GET /authorize`: validate the request and return where the browser goes
   * next. Until the client and its redirect URI check out, errors stay on the
   * team's error page; after that they go back to the client.
   */
  async start(query: Record<string, unknown>, session: ITeamSession): Promise<string> {
    const clientId = param(query, 'client_id')
    const redirectUri = param(query, 'redirect_uri')
    const client = clientId ? await this.clients.resolve(clientId) : undefined
    if (!client) return this.errorPage('invalid_client')
    if (!redirectUri || !matchesRedirectUri(client.redirectUris, redirectUri)) {
      return this.errorPage('invalid_redirect_uri')
    }

    const state = param(query, 'state')
    const fail = (error: string, description: string) =>
      this.clientError(redirectUri, state, error, description)

    if (param(query, 'response_type') !== 'code') {
      return fail('unsupported_response_type', "Only response_type 'code' is supported")
    }
    const challenge = param(query, 'code_challenge')
    if (!challenge || param(query, 'code_challenge_method') !== 'S256') {
      return fail('invalid_request', 'PKCE is required: code_challenge with method S256')
    }
    if (!PKCE_CHALLENGE.test(challenge)) {
      return fail('invalid_request', 'code_challenge is not a S256 challenge')
    }
    const server = this.serverFor(param(query, 'resource'))
    if (!server) {
      return fail('invalid_target', 'resource is not an MCP server of this team')
    }

    const authorization = new TeamAuthorization({
      status: 'pending',
      clientId: client.clientId,
      clientName: client.name,
      redirectUri,
      state,
      codeChallenge: challenge,
      server: server.name,
      scope: (param(query, 'scope') ?? '').split(' ').filter(Boolean).slice(0, 50),
      sessionId: session.sid,
      expiresAt: Date.now() + AUTHORIZATION_REQUEST_SECONDS * 1000,
    })
    await this.authorizations.create(authorization)
    return this.next(authorization, session)
  }

  /**
   * After signing in from the login page: move the request to the new session
   * (signing in changes the session id) and say where the browser goes next.
   */
  async continueAfterSignIn(
    id: string,
    previous: ITeamSession,
    session: ITeamSession,
  ): Promise<string> {
    const authorization = await this.pending(id, previous)
    authorization.rebind(session.sid)
    await this.authorizations.update(authorization)
    return this.next(authorization, session)
  }

  /**
   * "Use another account" on the consent page: move the request to `session`,
   * a new one with nobody signed in, and send the browser to the login page.
   */
  async switchAccount(
    id: string,
    previous: ITeamSession | undefined,
    session: ITeamSession,
  ): Promise<string> {
    const authorization = await this.pending(id, previous)
    authorization.rebind(session.sid)
    await this.authorizations.update(authorization)
    return this.pages.url('login', { request: id })
  }

  private serverFor(resource: string | undefined): IMcpTeamServer | undefined {
    if (resource) return this.registry.byResource(resource)
    // MCP clients must send `resource`; without it, only an unambiguous team qualifies.
    const all = this.registry.all()
    return all.length === 1 ? all[0] : undefined
  }

  /** Whether the session signed in with a source this server accepts. */
  private signedInFor(session: ITeamSession, server: IMcpTeamServer): boolean {
    return !!session.memberId && server.sources.some((source) => session.sources[source])
  }

  /**
   * Where a pending request goes now: the login page, the consent page, the
   * error page (no access), or straight back to the client with a code if the
   * member already consented.
   */
  async next(authorization: TeamAuthorization, session: ITeamSession): Promise<string> {
    const server = this.registry.get(authorization.server)
    if (!server) return this.errorPage('invalid_request')
    const id = authorization.id
    if (!this.signedInFor(session, server)) return this.pages.url('login', { request: id })
    // A browser can outlive the membership: someone removed needs an invitation, not a role.
    if (!(await this.access.isMember(session.memberId!))) return this.errorPage('not_a_member')
    const access = await this.access.of(session.memberId!, server)
    if (!access) return this.errorPage('no_access')
    const grant = await this.grants.findOneByMemberIdAndClientIdAndServer(
      access.member.id,
      authorization.clientId,
      server.name,
    )
    if (grant?.covers(this.scopesFor(authorization, access))) {
      return this.issueCode(authorization, access)
    }
    return this.pages.url('consent', { request: id })
  }

  /** A pending request this session may continue; throws `McpTeamError` otherwise. */
  async pending(id: string, session: ITeamSession | undefined): Promise<TeamAuthorization> {
    const authorization = id ? await this.authorizations.find(id) : null
    if (!authorization || authorization.status !== 'pending') {
      throw new McpTeamError('invalid_request', 400)
    }
    if (authorization.isExpired()) throw new McpTeamError('request_expired', 400)
    if (!session || !safeEqual(session.sid, authorization.sessionId)) {
      // Started in another browser: never let a link hand someone else's request over.
      throw new McpTeamError('invalid_request', 403)
    }
    return authorization
  }

  async describe(
    id: string,
    session: ITeamSession | undefined,
  ): Promise<IAuthorizationRequestInfo> {
    const authorization = await this.pending(id, session)
    const server = this.registry.get(authorization.server)
    const client = await this.clients.resolve(authorization.clientId)
    if (!server || !client) throw new McpTeamError('invalid_request', 400)
    const access = session?.memberId ? await this.access.of(session.memberId, server) : undefined
    return {
      id: authorization.id,
      client: this.clientInfo(client, authorization.redirectUri),
      server: { name: server.name, title: server.title, resource: server.resource },
      sources: server.sources,
      scopes: access ? this.scopesFor(authorization, access) : [],
    }
  }

  private clientInfo(client: TeamClient, redirectUri: string): IAuthorizationRequestInfo['client'] {
    return {
      id: client.clientId,
      name: client.name,
      uri: client.uri,
      logoUri: client.logoUri,
      redirectUri,
      redirectHost: new URL(redirectUri).host,
    }
  }

  /** The member's permissions, narrowed to what the client asked for if it asked for any of them. */
  private scopesFor(authorization: TeamAuthorization, access: ITeamAccess): string[] {
    const asked = authorization.scope.filter((scope) => access.permissions.includes(scope))
    return asked.length > 0 ? asked : access.permissions
  }

  /** The consent page's yes: remember the consent and send the browser back with a code. */
  async approve(id: string, session: ITeamSession | undefined): Promise<string> {
    const authorization = await this.pending(id, session)
    const server = this.registry.get(authorization.server)
    if (!server || !session || !this.signedInFor(session, server)) {
      throw new McpTeamError('session_required', 401)
    }
    const access = await this.access.of(session.memberId!, server)
    if (!access) return this.errorPage('no_access')
    const scopes = this.scopesFor(authorization, access)
    const grant = await this.grants.findOneByMemberIdAndClientIdAndServer(
      access.member.id,
      authorization.clientId,
      server.name,
    )
    if (grant) {
      grant.widen(scopes)
      await this.grants.update(grant)
    } else {
      await this.grants.create(
        new TeamGrant({
          memberId: access.member.id,
          clientId: authorization.clientId,
          server: server.name,
          scopes,
        }),
      )
    }
    return this.issueCode(authorization, access)
  }

  /** The consent page's no. */
  async deny(id: string, session: ITeamSession | undefined): Promise<string> {
    const authorization = await this.pending(id, session)
    authorization.deny()
    await this.authorizations.update(authorization)
    return this.clientError(
      authorization.redirectUri,
      authorization.state,
      'access_denied',
      'The person did not allow access',
    )
  }

  private async issueCode(authorization: TeamAuthorization, access: ITeamAccess): Promise<string> {
    const code = randomToken(32)
    authorization.approve(access.member.id, sha256(code))
    await this.authorizations.update(authorization)
    const url = new URL(authorization.redirectUri)
    url.searchParams.set('code', code)
    if (authorization.state !== undefined) url.searchParams.set('state', authorization.state)
    url.searchParams.set('iss', this.signer.issuer)
    return url.toString()
  }

  /** `POST /token`. */
  async token(body: Record<string, unknown>): Promise<ITokenResponse> {
    const grantType = param(body, 'grant_type')
    if (grantType === 'authorization_code') return this.redeemCode(body)
    if (grantType === 'refresh_token') return this.refresh(body)
    throw new TeamOAuthError(
      'unsupported_grant_type',
      'grant_type must be authorization_code or refresh_token',
    )
  }

  private async redeemCode(body: Record<string, unknown>): Promise<ITokenResponse> {
    const code = param(body, 'code')
    const verifier = param(body, 'code_verifier')
    const clientId = param(body, 'client_id')
    if (!code || !verifier || !clientId) {
      throw new TeamOAuthError('invalid_request', 'code, code_verifier and client_id are required')
    }
    const codeHash = sha256(code)
    return this.locker.withKey(`mcp-teams:code:${codeHash}`).run(async () => {
      const authorization = await this.authorizations.findOneByCodeHash(codeHash)
      if (!authorization) throw new TeamOAuthError('invalid_grant', 'Unknown authorization code')
      if (authorization.status === 'used') {
        // A replayed code: whoever has it is not the client. Revoke what it produced.
        logger.warn(`Authorization code replayed for client ${authorization.clientId}`)
        if (authorization.familyId) await this.revokeFamily(authorization.familyId)
        throw new TeamOAuthError('invalid_grant', 'The authorization code was already used')
      }
      if (authorization.status !== 'approved' || authorization.isExpired()) {
        throw new TeamOAuthError('invalid_grant', 'The authorization code expired')
      }
      if (authorization.clientId !== clientId) {
        throw new TeamOAuthError('invalid_grant', 'The code was issued to another client')
      }
      const redirectUri = param(body, 'redirect_uri')
      if (redirectUri !== undefined && redirectUri !== authorization.redirectUri) {
        throw new TeamOAuthError('invalid_grant', 'redirect_uri does not match')
      }
      if (
        !PKCE_VERIFIER.test(verifier) ||
        !safeEqual(pkceChallenge(verifier), authorization.codeChallenge)
      ) {
        throw new TeamOAuthError('invalid_grant', 'code_verifier does not match the challenge')
      }
      const server = this.registry.get(authorization.server)
      const resource = param(body, 'resource')
      if (!server || (resource && this.registry.byResource(resource)?.name !== server.name)) {
        throw new TeamOAuthError('invalid_target', 'resource does not match the authorization')
      }
      const access = await this.access.of(authorization.memberId!, server)
      if (!access) throw new TeamOAuthError('invalid_grant', 'No access to this server')

      const familyId = randomToken(16)
      authorization.redeem(familyId)
      await this.authorizations.update(authorization)
      return this.issueTokens(
        access,
        server,
        clientId,
        this.scopesFor(authorization, access),
        familyId,
      )
    })
  }

  private async refresh(body: Record<string, unknown>): Promise<ITokenResponse> {
    const token = param(body, 'refresh_token')
    const clientId = param(body, 'client_id')
    if (!token || !clientId) {
      throw new TeamOAuthError('invalid_request', 'refresh_token and client_id are required')
    }
    const tokenHash = sha256(token)
    return this.locker.withKey(`mcp-teams:refresh:${tokenHash}`).run(async () => {
      const stored = await this.refreshTokens.findOneByTokenHash(tokenHash)
      if (!stored) throw new TeamOAuthError('invalid_grant', 'Unknown refresh token')
      if (stored.status === 'rotated') {
        // Reuse of a rotated token: it leaked. Revoke the whole family (RFC 9700 §4.14).
        logger.warn(`Refresh token reused for member ${stored.memberId}: revoking its family`)
        await this.revokeFamily(stored.familyId)
        throw new TeamOAuthError('invalid_grant', 'The refresh token was already used')
      }
      if (stored.status !== 'active' || stored.isExpired()) {
        throw new TeamOAuthError('invalid_grant', 'The refresh token expired or was revoked')
      }
      if (stored.clientId !== clientId) {
        throw new TeamOAuthError('invalid_grant', 'The refresh token belongs to another client')
      }
      const server = this.registry.get(stored.server)
      const resource = param(body, 'resource')
      if (!server || (resource && this.registry.byResource(resource)?.name !== server.name)) {
        throw new TeamOAuthError('invalid_target', 'resource does not match the refresh token')
      }
      const access = await this.access.of(stored.memberId, server)
      if (!access) {
        await this.revokeFamily(stored.familyId)
        throw new TeamOAuthError('invalid_grant', 'No access to this server anymore')
      }
      stored.rotate()
      await this.refreshTokens.update(stored)
      const scope = stored.scope.filter((s) => access.permissions.includes(s))
      return this.issueTokens(
        access,
        server,
        clientId,
        scope.length > 0 ? scope : access.permissions,
        stored.familyId,
        stored.sessionExpiresAt,
      )
    })
  }

  private async issueTokens(
    access: ITeamAccess,
    server: IMcpTeamServer,
    clientId: string,
    scope: string[],
    familyId: string,
    sessionExpiresAt?: number,
  ): Promise<ITokenResponse> {
    const refreshToken = `tr_${randomToken(32)}`
    await this.refreshTokens.create(
      new TeamRefreshToken({
        tokenHash: sha256(refreshToken),
        familyId,
        clientId,
        memberId: access.member.id,
        server: server.name,
        scope,
        status: 'active',
        lastUsedAt: Date.now(),
        sessionExpiresAt,
      }),
    )
    access.member.seen()
    await this.members.update(access.member)
    const accessToken = this.signer.signAccessToken({
      sub: access.member.id,
      aud: server.resource,
      client_id: clientId,
      scope: scope.join(' '),
      ...(access.role !== undefined ? { role: access.role } : {}),
    })
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_SECONDS,
      refresh_token: refreshToken,
      scope: scope.join(' '),
    }
  }

  private async revokeFamily(familyId: string): Promise<void> {
    for (const token of await this.refreshTokens.findByFamilyId(familyId)) {
      if (token.status === 'revoked') continue
      token.revoke()
      await this.refreshTokens.update(token)
    }
  }

  /** `POST /revoke` (RFC 7009): revokes a refresh token and its family. Always succeeds. */
  async revoke(body: Record<string, unknown>): Promise<void> {
    const token = param(body, 'token')
    const clientId = param(body, 'client_id')
    if (!token) throw new TeamOAuthError('invalid_request', 'token is required')
    const stored = await this.refreshTokens.findOneByTokenHash(sha256(token))
    // Access tokens are short-lived JWTs checked against the member on every request.
    if (!stored || (clientId && stored.clientId !== clientId)) return
    await this.revokeFamily(stored.familyId)
  }

  /** Revoke every refresh token and consent of a member, on one server or all of them. */
  async revokeMember(memberId: string, server?: string): Promise<void> {
    for (const token of await this.refreshTokens.findByMemberIdAndStatus(memberId, 'active')) {
      if (server && token.server !== server) continue
      token.revoke()
      await this.refreshTokens.update(token)
    }
    for (const grant of await this.grants.findByMemberId(memberId)) {
      if (server && grant.server !== server) continue
      await this.grants.delete(grant)
    }
  }
}
