import express, { type Express, type Request, type Response } from 'express'

import { InMemoryLocker } from '@/addon/lock/InMemoryLocker'
import { InMemoryRateLimiter } from '@/addon/rate-limit/InMemoryRateLimiter'
import { type DependencyContainer } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Logger } from '@/core/logger'
import { RateLimiter } from '@/core/rate-limit'
import { isSameOriginRequest, setSensitivePageHeaders } from '@/feature/ui-controller'
import { McpTeamError, type McpTeamErrorCode, TeamOAuthError } from './errors'
import { TeamInvitations } from './invitations/TeamInvitations'
import { McpTeamConfig } from './McpTeamConfig'
import { McpTeamSigner } from './McpTeamSigner'
import { type IMcpTeamMessages } from './messages'
import { TeamMembership } from './members/TeamMembership'
import { TeamPasskeyRepository } from './members/TeamPasskey'
import { TeamClients } from './oauth/TeamClients'
import { TeamOAuthServer } from './oauth/TeamOAuthServer'
import { TeamPages } from './pages/TeamPages'
import { TeamPasskeys } from './passkeys/TeamPasskeys'
import { CHALLENGE_SECONDS, TeamSessions } from './session/TeamSessions'
import { describeUserAgent, timeZoneOf } from './util'

/** Every endpoint of the team's authorization server lives under this fixed prefix. */
export const TEAMS_PREFIX = '/_teams'

const logger = new Logger('wabot:mcp-teams')

/** RFC 8414 metadata of the team's authorization server. */
export function authorizationServerMetadata(issuer: string): Record<string, unknown> {
  return {
    issuer,
    authorization_endpoint: `${issuer}${TEAMS_PREFIX}/authorize`,
    token_endpoint: `${issuer}${TEAMS_PREFIX}/token`,
    registration_endpoint: `${issuer}${TEAMS_PREFIX}/register`,
    revocation_endpoint: `${issuer}${TEAMS_PREFIX}/revoke`,
    jwks_uri: `${issuer}${TEAMS_PREFIX}/jwks`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }
}

const LIMITS = {
  register: { limit: 20, windowSeconds: 3600 },
  authorize: { limit: 60, windowSeconds: 60 },
  token: { limit: 120, windowSeconds: 60 },
  passkey: { limit: 30, windowSeconds: 60 },
  status: { limit: 120, windowSeconds: 60 },
}

const mounted = new WeakSet<Express>()

class TooManyRequests extends Error {
  constructor(readonly retryAfter: number) {
    super('Too many requests')
  }
}

function publicJson(res: Response, body: unknown): void {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Cache-Control', 'public, max-age=3600')
  res.json(body)
}

/** CORS for the endpoints agents call from a browser: they never use cookies. */
function cors(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, MCP-Protocol-Version')
}

function sendOAuthError(res: Response, err: unknown): void {
  if (err instanceof TooManyRequests) {
    res.setHeader('Retry-After', String(err.retryAfter))
    res.status(429).json({ error: 'slow_down', error_description: 'Too many requests' })
    return
  }
  if (err instanceof TeamOAuthError) {
    res.status(err.status).json({ error: err.error, error_description: err.description })
    return
  }
  logger.error('MCP Teams endpoint failed', err)
  res.status(500).json({ error: 'server_error', error_description: 'Unexpected error' })
}

/** Errors for the browser helper: a code, and its message in the team's language. */
function sendPageError(res: Response, err: unknown, messages: IMcpTeamMessages): void {
  const send = (status: number, code: McpTeamErrorCode) =>
    res.status(status).json({ error: { message: messages.errors[code], code } })
  if (err instanceof TooManyRequests) {
    res.setHeader('Retry-After', String(err.retryAfter))
    send(429, 'too_many_attempts')
    return
  }
  if (err instanceof McpTeamError) {
    send(err.httpCode ?? 400, err.code)
    return
  }
  logger.error('MCP Teams endpoint failed', err)
  send(500, 'unexpected')
}

/**
 * Mount the team's authorization server once per Express app, whatever the
 * number of servers using `@mcpTeam`. The issuer has no path, so its metadata
 * lives at the root `/.well-known/oauth-authorization-server`.
 */
export function mountTeamEndpoints(app: Express, container: DependencyContainer): void {
  if (mounted.has(app)) return
  mounted.add(app)
  if (!container.isRegistered(Locker, true)) {
    container.register(Locker, { useValue: new InMemoryLocker() })
  }
  if (!container.isRegistered(RateLimiter, true)) {
    container.register(RateLimiter, { useValue: new InMemoryRateLimiter() })
  }
  // Fails startup, naming what is missing, if the app lacks one of its four pages.
  container.resolve(TeamPages).check()

  const signer = container.resolve(McpTeamSigner)
  const config = container.resolve(McpTeamConfig)
  const sessions = container.resolve(TeamSessions)
  const limiter = container.resolve(RateLimiter)
  const metadata = authorizationServerMetadata(signer.issuer)
  const oauth = () => container.resolve(TeamOAuthServer)
  const invitations = () => container.resolve(TeamInvitations)
  const body = [
    express.json({ limit: '32kb' }),
    express.urlencoded({ extended: false, limit: '32kb' }),
  ]

  async function limit(req: Request, name: keyof typeof LIMITS): Promise<void> {
    const result = await limiter.hit(`mcp-teams:${name}:${req.ip}`, LIMITS[name])
    if (!result.allowed) {
      throw new TooManyRequests(
        Math.max(1, Math.ceil((result.resetAt.getTime() - Date.now()) / 1000)),
      )
    }
  }

  /** The browser endpoints the helper calls: same origin only, never cached. */
  function pageEndpoint(handler: (req: Request, res: Response) => Promise<void>) {
    return async (req: Request, res: Response) => {
      setSensitivePageHeaders(res)
      try {
        if (!isSameOriginRequest(req, signer.issuer)) {
          throw new McpTeamError('cross_site', 403)
        }
        await handler(req, res)
      } catch (err) {
        sendPageError(res, err, config.messages)
      }
    }
  }

  app.get('/.well-known/oauth-authorization-server', (_req, res) => publicJson(res, metadata))
  app.get(`${TEAMS_PREFIX}/jwks`, (_req, res) => publicJson(res, signer.jwks()))

  for (const route of ['register', 'token', 'revoke']) {
    app.options(`${TEAMS_PREFIX}/${route}`, (_req, res) => {
      cors(res)
      res.status(204).end()
    })
  }

  app.post(`${TEAMS_PREFIX}/register`, ...body, async (req, res) => {
    cors(res)
    res.setHeader('Cache-Control', 'no-store')
    try {
      await limit(req, 'register')
      const client = await container.resolve(TeamClients).register(req.body, req.ip)
      res.status(201).json(client)
    } catch (err) {
      sendOAuthError(res, err)
    }
  })

  app.get(`${TEAMS_PREFIX}/authorize`, async (req, res) => {
    setSensitivePageHeaders(res)
    try {
      await limit(req, 'authorize')
      const session = sessions.readOrCreate(req)
      const next = await oauth().start(req.query as Record<string, unknown>, session)
      sessions.write(res, session)
      res.redirect(302, next)
    } catch (err) {
      if (err instanceof TooManyRequests) {
        res.setHeader('Retry-After', String(err.retryAfter))
        res.status(429).type('text/plain').send('Too many requests')
        return
      }
      logger.error('MCP Teams /authorize failed', err)
      res.redirect(302, oauth().errorPage('invalid_request'))
    }
  })

  app.post(`${TEAMS_PREFIX}/token`, ...body, async (req, res) => {
    cors(res)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Pragma', 'no-cache')
    try {
      await limit(req, 'token')
      res.json(await oauth().token(req.body ?? {}))
    } catch (err) {
      sendOAuthError(res, err)
    }
  })

  app.post(`${TEAMS_PREFIX}/revoke`, ...body, async (req, res) => {
    cors(res)
    try {
      await limit(req, 'token')
      await oauth().revoke(req.body ?? {})
      res.status(200).end()
    } catch (err) {
      sendOAuthError(res, err)
    }
  })

  // Passkey sign-in, from the login page (with ?request=) or any team page.
  app.post(
    `${TEAMS_PREFIX}/passkey/login/options`,
    express.json({ limit: '8kb' }),
    pageEndpoint(async (req, res) => {
      await limit(req, 'passkey')
      const session = sessions.readOrCreate(req)
      const { options, challenge } = await container.resolve(TeamPasskeys).authenticationOptions()
      session.challenge = {
        value: challenge,
        purpose: 'login',
        expiresAt: Date.now() + CHALLENGE_SECONDS * 1000,
      }
      sessions.write(res, session)
      res.json(options)
    }),
  )

  app.post(
    `${TEAMS_PREFIX}/passkey/login/verify`,
    express.json({ limit: '32kb' }),
    pageEndpoint(async (req, res) => {
      await limit(req, 'passkey')
      const session = sessions.read(req)
      const challenge = session?.challenge
      if (!session || challenge?.purpose !== 'login' || challenge.expiresAt < Date.now()) {
        throw new McpTeamError('sign_in_expired', 400)
      }
      session.challenge = undefined
      sessions.write(res, session)
      const response = req.body?.response
      const credentialId = typeof response?.id === 'string' ? response.id : ''
      const passkey = await container
        .resolve(TeamPasskeyRepository)
        .findOneByCredentialId(credentialId)
      if (!passkey) {
        throw new McpTeamError('passkey_unknown', 401)
      }
      const counter = await container
        .resolve(TeamPasskeys)
        .verifyAuthentication(response, challenge.value, passkey)
      if (counter === undefined) {
        throw new McpTeamError('passkey_failed', 401)
      }
      const membership = container.resolve(TeamMembership)
      const member = await membership.findActiveById(passkey.memberId)
      if (!member) throw new McpTeamError('not_a_member', 403)
      await membership.passkeyUsed(passkey, counter)
      await membership.signedInFrom(member, timeZoneOf(req.body?.timeZone))
      const signedIn = sessions.signIn(session, member.id, 'passkey')
      const request = typeof req.body?.request === 'string' ? req.body.request : undefined
      const redirect = request
        ? await oauth().continueAfterSignIn(request, session, signedIn)
        : undefined
      sessions.write(res, signedIn)
      res.json({ redirect: redirect ?? null })
    }),
  )

  // Joining with a passkey, from the join page (?token=).
  app.post(
    `${TEAMS_PREFIX}/passkey/join/options`,
    express.json({ limit: '8kb' }),
    pageEndpoint(async (req, res) => {
      await limit(req, 'passkey')
      const session = sessions.readOrCreate(req)
      const options = await invitations().startPasskeyJoin(
        String(req.body?.token ?? ''),
        req.body ?? {},
        session,
      )
      sessions.write(res, session)
      res.json(options)
    }),
  )

  app.post(
    `${TEAMS_PREFIX}/passkey/join/verify`,
    express.json({ limit: '32kb' }),
    pageEndpoint(async (req, res) => {
      await limit(req, 'passkey')
      const session = sessions.read(req)
      if (!session) throw new McpTeamError('registration_expired', 400)
      try {
        const result = await invitations().finishPasskeyJoin(
          String(req.body?.token ?? ''),
          req.body?.response,
          session,
          describeUserAgent(req.get('user-agent')),
          timeZoneOf(req.body?.timeZone),
        )
        sessions.write(res, result.session)
        res.json({ status: result.status, ...(result.code ? { code: result.code } : {}) })
      } catch (err) {
        sessions.write(res, session) // the challenge is spent either way
        throw err
      }
    }),
  )

  app.get(
    `${TEAMS_PREFIX}/join/status`,
    pageEndpoint(async (req, res) => {
      await limit(req, 'status')
      const session = sessions.read(req)
      const result = await invitations().status(String(req.query.token ?? ''), session)
      if (result.session) sessions.write(res, result.session)
      res.json({ status: result.status })
    }),
  )
}
