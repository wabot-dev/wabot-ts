import { type Request, type Response } from 'express'

import { inject, injectable } from '@/core/injection'
import { EXPRESS_REQ, EXPRESS_RES } from '@/feature/rest-controller'
import { redirect, type UiRedirect } from '@/feature/ui-controller'
import { McpTeamError, type McpTeamErrorCode } from '../errors'
import {
  type IInvitationInfo,
  type JoinStatus,
  TeamInvitations,
} from '../invitations/TeamInvitations'
import { McpTeamConfig } from '../McpTeamConfig'
import { McpTeamRegistry } from '../McpTeamRegistry'
import { type TeamRole } from '../members/TeamMember'
import { TeamMembership } from '../members/TeamMembership'
import { type IAuthorizationRequestInfo, TeamOAuthServer } from '../oauth/TeamOAuthServer'
import { TeamSessions } from '../session/TeamSessions'
import { TeamAccess } from '../TeamAccess'
import { TEAM_PAGE_LOCAL } from './McpTeamPageGuard'

/** The member signed in on this browser. */
export interface IMcpTeamSessionMember {
  id: string
  email: string
  name?: string
  teamRole?: TeamRole
}

export interface IConsentRequestInfo extends IAuthorizationRequestInfo {
  teammate: IMcpTeamSessionMember & { role?: string }
}

/** How to connect one server from each kind of agent. */
export interface IMcpTeamConnectOption {
  server: string
  title?: string
  role?: string
  /** The MCP URL: claude.ai/Desktop connectors and any agent with OAuth. */
  url: string
  claudeCode: string
  cursor: string
  vscode: string
}

/**
 * What the team pages (`@mcpTeamPage`) need from the framework: the request
 * behind `?request=` or `?token=`, the decisions (`approve`, `deny`) and how
 * to connect an agent. Inject it in the page controller; it works on the
 * current request's session cookie.
 */
@injectable()
export class McpTeam {
  constructor(
    @inject(EXPRESS_REQ) private readonly req: Request,
    @inject(EXPRESS_RES) private readonly res: Response,
    private readonly sessions: TeamSessions,
    private readonly oauth: TeamOAuthServer,
    private readonly invitations: TeamInvitations,
    private readonly membership: TeamMembership,
    private readonly registry: McpTeamRegistry,
    private readonly access: TeamAccess,
    private readonly config: McpTeamConfig,
  ) {}

  /** A refusal from the team reaches the page in the team's language. */
  private async localized<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (err) {
      if (err instanceof McpTeamError) err.localized(this.config.messages)
      throw err
    }
  }

  private session() {
    return this.sessions.read(this.req)
  }

  /** Decisions only from team pages, which the framework protects against CSRF and framing. */
  private assertTeamPage(method: string): void {
    if (this.res.locals?.[TEAM_PAGE_LOCAL] !== true) {
      throw new Error(`McpTeam.${method}() must be called from a controller with @mcpTeamPage`)
    }
  }

  /** The invitation behind the join page's `?token=`. */
  invitation(token: string): Promise<IInvitationInfo> {
    return this.localized(() => this.invitations.describe(token, this.session()))
  }

  /**
   * Whether an admin confirmed this browser's registration yet. Once they do,
   * the browser is signed in as the new member.
   */
  joinStatus(token: string): Promise<JoinStatus> {
    return this.localized(async () => {
      const result = await this.invitations.status(token, this.session())
      if (result.session) this.sessions.write(this.res, result.session)
      return result.status
    })
  }

  /** The request behind the login page's `?request=`: the client, the server and how to sign in. */
  loginRequest(request: string): Promise<IAuthorizationRequestInfo> {
    return this.localized(() => this.oauth.describe(request, this.session()))
  }

  /** The request behind the consent page's `?request=`, with who is signed in. */
  authorizationRequest(request: string): Promise<IConsentRequestInfo> {
    return this.localized(() => this.consentRequest(request))
  }

  private async consentRequest(request: string): Promise<IConsentRequestInfo> {
    const session = this.session()
    const info = await this.oauth.describe(request, session)
    const member = session?.memberId
      ? await this.membership.findActiveById(session.memberId)
      : undefined
    if (!member) throw new McpTeamError('session_required', 401)
    const server = this.registry.get(info.server.name)
    const access = server ? await this.access.forMember(member, server) : undefined
    if (!access) throw new McpTeamError('no_access', 403)
    return {
      ...info,
      teammate: {
        id: member.id,
        email: member.email,
        ...(member.name ? { name: member.name } : {}),
        ...(member.teamRole ? { teamRole: member.teamRole } : {}),
        ...(access.role ? { role: access.role } : {}),
      },
    }
  }

  /** Allow: back to the agent with the authorization code (`code`, `state`, `iss`). */
  async approve(request: string): Promise<UiRedirect> {
    this.assertTeamPage('approve')
    return redirect(await this.localized(() => this.oauth.approve(request, this.session())), 303)
  }

  /** Deny: back to the agent with `access_denied`. */
  async deny(request: string): Promise<UiRedirect> {
    this.assertTeamPage('deny')
    return redirect(await this.localized(() => this.oauth.deny(request, this.session())), 303)
  }

  /**
   * "Use another account" on the consent page: signs this browser out and
   * goes to the login page of the same request, where the passkey prompt lets
   * the person pick another account. Call it from an `@action`.
   */
  async switchAccount(request: string): Promise<UiRedirect> {
    this.assertTeamPage('switchAccount')
    const session = this.sessions.create()
    const location = await this.localized(() =>
      this.oauth.switchAccount(request, this.session(), session),
    )
    this.sessions.write(this.res, session)
    return redirect(location, 303)
  }

  /** Who is signed in on this browser, if anyone. */
  async teammate(): Promise<IMcpTeamSessionMember | undefined> {
    const session = this.session()
    const member = session?.memberId
      ? await this.membership.findActiveById(session.memberId)
      : undefined
    if (!member) return undefined
    return {
      id: member.id,
      email: member.email,
      ...(member.name ? { name: member.name } : {}),
      ...(member.teamRole ? { teamRole: member.teamRole } : {}),
    }
  }

  /** One entry per server the signed-in member can use, with how to add it to each agent. */
  async connectOptions(): Promise<IMcpTeamConnectOption[]> {
    const session = this.session()
    const member = session?.memberId
      ? await this.membership.findActiveById(session.memberId)
      : undefined
    if (!member) return []
    const options: IMcpTeamConnectOption[] = []
    for (const server of this.registry.all()) {
      const access = await this.access.forMember(member, server)
      if (!access) continue
      const config = { url: server.resource }
      options.push({
        server: server.name,
        ...(server.title ? { title: server.title } : {}),
        ...(access.role ? { role: access.role } : {}),
        url: server.resource,
        claudeCode: `claude mcp add --transport http ${server.name} ${server.resource}`,
        cursor:
          'cursor://anysphere.cursor-deeplink/mcp/install?' +
          new URLSearchParams({
            name: server.name,
            config: Buffer.from(JSON.stringify(config)).toString('base64'),
          }).toString(),
        vscode:
          'vscode:mcp/install?' +
          encodeURIComponent(
            JSON.stringify({ name: server.name, type: 'http', url: server.resource }),
          ),
      })
    }
    return options
  }

  /** Sign this browser out of the team. */
  signOut(): void {
    this.assertTeamPage('signOut')
    this.sessions.clear(this.res)
  }

  /**
   * A default message, in the team's language (`MCP_TEAMS_LANGUAGE`), for the
   * error page's `?error=` code. Unknown codes read as invalid requests.
   */
  describeError(code: string | undefined): { code: McpTeamErrorCode; message: string } {
    const { errors } = this.config.messages
    const known = (
      code && Object.hasOwn(errors, code) ? code : 'invalid_request'
    ) as McpTeamErrorCode
    return { code: known, message: errors[known] }
  }
}
