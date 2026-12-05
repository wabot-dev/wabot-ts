import { type Express, type Request } from 'express'

import { setAuditActor } from '@/core/audit'
import { Auth } from '@/core/auth'
import { type DependencyContainer } from '@/core/injection'
import { Logger } from '@/core/logger'
import {
  type IMcpAuthorization,
  type IMcpAuthorizationContext,
  type IMcpProtectedResourceMetadata,
  MCP_ERROR,
  McpAccessToken,
  McpAuthError,
  McpError,
} from '@/feature/mcp'
import { type IMcpTeamOptions } from './IMcpTeamOptions'
import { TeamInvitations } from './invitations/TeamInvitations'
import { McpTeamConfig } from './McpTeamConfig'
import { mountTeamEndpoints } from './McpTeamEndpoints'
import { McpTeamRegistry, type IMcpTeamServer } from './McpTeamRegistry'
import { McpTeammate, TEAM_MANAGE } from './McpTeammate'
import { McpTeamSigner } from './McpTeamSigner'
import { preloadPasskeys } from './passkeys/TeamPasskeys'
import { TeamAccess } from './TeamAccess'

const WELL_KNOWN = '/.well-known/oauth-protected-resource'
const logger = new Logger('wabot:mcp-teams')
const bootstrapped = new WeakSet<Express>()

/**
 * How a server with `@mcpTeam` authorizes each request: a token this app's
 * team issued for this server, from a member who is still active and still
 * has a role here. The member and the role are read on every request, with no
 * cache, so a change applies on the next call.
 */
export class McpTeamAuthorization implements IMcpAuthorization {
  readonly metadata: IMcpProtectedResourceMetadata
  readonly metadataPaths: string[]
  readonly server: IMcpTeamServer

  private readonly audience: string[]
  private readonly baseContainer: DependencyContainer

  constructor(context: IMcpAuthorizationContext, options: IMcpTeamOptions) {
    const className = context.serverConstructor.name
    if (!context.config.name) {
      throw new Error(
        `@mcpTeam on ${className}: give @mcpServer an explicit name. Roles are stored under it, ` +
          'and the default (the class name) would change if the class were renamed.',
      )
    }
    this.baseContainer = context.baseContainer
    const config = context.baseContainer.resolve(McpTeamConfig)

    const roles = new Map(Object.entries(options.roles).map(([name, perms]) => [name, [...perms]]))
    const permissions = new Map(Object.entries(options.permissions ?? {}))
    const granted = new Set([...roles.values()].flat())
    for (const permission of granted) {
      if (!context.scopes.includes(permission) && !permissions.has(permission)) {
        logger.warn(
          `@mcpTeam on ${className}: no tool asks for the permission '${permission}' (typo?). ` +
            'If the app checks it itself with teammate.can(), declare it in permissions.',
        )
      }
    }
    for (const permission of permissions.keys()) {
      if (!granted.has(permission)) {
        logger.warn(
          `@mcpTeam on ${className}: no role grants the permission '${permission}', so only the owner has it`,
        )
      }
    }
    for (const scope of context.scopes) {
      if (scope !== TEAM_MANAGE && !granted.has(scope)) {
        logger.warn(
          `@mcpTeam on ${className}: no role grants '${scope}', so only the owner can use its tools`,
        )
      }
    }

    const resource = `${config.url}${context.path}`
    this.server = {
      name: context.name,
      ...(context.title ? { title: context.title } : {}),
      path: context.path,
      resource,
      sources: options.login.map((source) => source.name),
      roles,
      permissions,
      scopes: context.scopes.filter((scope) => scope !== TEAM_MANAGE),
    }
    context.baseContainer.resolve(McpTeamRegistry).register(this.server)

    this.audience = resource.endsWith('/')
      ? [resource, resource.slice(0, -1)]
      : [resource, `${resource}/`]
    this.metadata = {
      resource,
      authorization_servers: [config.url],
      bearer_methods_supported: ['header'],
      resource_name: context.title ?? context.name,
    }
    this.metadataPaths = [`${WELL_KNOWN}${context.path.replace(/\/$/, '')}`]
  }

  mount(app: Express): void {
    mountTeamEndpoints(app, this.baseContainer)
    if (bootstrapped.has(app)) return
    bootstrapped.add(app)
    const container = this.baseContainer
    if (this.server.sources.includes('passkey')) {
      // A missing @simplewebauthn/server is a setup mistake: say so at startup, not at the first sign-in.
      preloadPasskeys().catch((err) => {
        logger.error((err as Error).message)
        console.error(`\n  ✗  MCP Teams: ${(err as Error).message}\n`)
      })
    }
    // Once every server is registered: while the team has no owner, a link to become it.
    setImmediate(() => {
      container
        .resolve(TeamInvitations)
        .ownerLink()
        .then((link) => {
          if (!link) return
          // Printed like the runner's own startup lines: the logger is silent by default, and
          // without this link nobody can ever administer the team.
          console.log(
            `\n  →  MCP Teams has no owner yet. Open this single-use link within 24 hours to ` +
              `become the owner\n     (a new one is made on every start until someone does):\n\n` +
              `     ${link}\n`,
          )
        })
        .catch((err) => logger.error('MCP Teams could not create the owner link', err))
    })
  }

  private resourceMetadataUrl(): string {
    return `${new URL(this.server.resource).origin}${this.metadataPaths[0]}`
  }

  /** 401 with the challenge that sends the agent to authorize (again). */
  private refuse(message: string, invalidToken = true): McpAuthError {
    return new McpAuthError(401, message, {
      resourceMetadata: this.resourceMetadataUrl(),
      ...(invalidToken ? { error: 'invalid_token' as const } : {}),
    })
  }

  async authenticate(req: Request, container: DependencyContainer): Promise<McpTeammate> {
    const header = req.get('authorization')
    const match = header ? /^Bearer +(\S+) *$/i.exec(header) : null
    if (!match) {
      throw this.refuse(
        header ? 'Malformed Authorization header' : 'Authorization required',
        !!header,
      )
    }

    let claims
    try {
      claims = container.resolve(McpTeamSigner).verifyAccessToken(match[1]!, this.audience)
    } catch (err) {
      throw this.refuse(
        err instanceof Error ? `Invalid access token: ${err.message}` : 'Invalid access token',
      )
    }

    const access = await container.resolve(TeamAccess).of(claims.sub, this.server)
    if (!access) {
      const member = await container.resolve(TeamAccess).isMember(claims.sub)
      throw this.refuse(member ? 'No access to this server' : 'Not a member of this team')
    }
    const { member, role, permissions } = access
    const teammate = new McpTeammate({
      id: member.id,
      server: this.server.name,
      email: member.email,
      name: member.name,
      role,
      teamRole: member.teamRole,
      permissions,
      attributes: member.attributes,
      ...(member.timeZone ? { timeZone: member.timeZone } : {}),
    })

    container.register(McpTeammate, { useValue: teammate })
    container.register(McpAccessToken, {
      useValue: new McpAccessToken(match[1]!, claims as unknown as Record<string, unknown>),
    })
    container.resolve<Auth<any>>(Auth).assign({
      id: member.id,
      email: member.email,
      ...(role !== undefined ? { role } : {}),
      ...(member.teamRole ? { teamRole: member.teamRole } : {}),
    })
    setAuditActor({ type: 'user', id: member.id, label: member.email })
    return teammate
  }

  assertAllowed(container: DependencyContainer, scopes: readonly string[]): void {
    const teammate = container.resolve(McpTeammate)
    const missing = scopes.filter((scope) => !teammate.can(scope))
    if (missing.length === 0) return
    // Not an OAuth challenge: a new token would carry the same role. Only an admin can change it.
    const role = teammate.role ? `'${teammate.role}'` : 'none'
    throw new McpError({
      code: MCP_ERROR.requestRefused,
      message: `Not allowed: your role on this server (${role}) lacks ${missing.join(', ')}. Ask an admin.`,
      httpStatus: 403,
      data: { httpStatus: 403, missing },
    })
  }

  /** The member: changes to their roles reach their agents' streams (tools/list_changed). */
  subject(container: DependencyContainer): string | undefined {
    return container.isRegistered(McpTeammate) ? container.resolve(McpTeammate).id : undefined
  }

  canSee(container: DependencyContainer, scopes: readonly string[]): boolean {
    const teammate = container.resolve(McpTeammate)
    return scopes.every((scope) => teammate.can(scope))
  }
}
