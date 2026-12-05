import { description } from '@/core/description'
import { type DependencyContainer, injectable } from '@/core/injection'
import {
  isIn,
  isNotEmpty,
  isNumber,
  isOptional,
  isArray,
  isString,
  max,
  min,
} from '@/core/validation'
import { McpRequestContext, mcpScopes } from '@/feature/mcp'
import { toolOptions, tools } from '@/feature/tool'
import { TeamInvitations } from '../invitations/TeamInvitations'
import { McpTeamConfig } from '../McpTeamConfig'
import { type McpTeamAdminTool } from '../messages'
import { McpTeamRegistry } from '../McpTeamRegistry'
import { McpTeammate, TEAM_MANAGE } from '../McpTeammate'
import { type TeamMember } from '../members/TeamMember'
import { TeamAdminError, TeamMembership } from '../members/TeamMembership'

/**
 * A confirmation is a form with no fields: the client's accept button is the
 * yes. Never a "tick to confirm" box: people submit without ticking it.
 */
export class McpTeamConfirmation {}

/** The tool's title in `MCP_TEAMS_LANGUAGE`: people see it on every call. */
function title(tool: McpTeamAdminTool) {
  return (container: DependencyContainer) => container.resolve(McpTeamConfig).messages.titles[tool]
}

const NO_FORMS =
  'Not done: this action needs a confirmation form, and this client does not support MCP ' +
  'forms (elicitation). Use a client that does, such as Claude Code or claude.ai.'

export class InviteTeammateArgs {
  @isString()
  @isNotEmpty()
  @description('Email of the person to invite')
  email!: string

  @isOptional()
  @isString()
  @description('Their name, as the admin knows it')
  name?: string

  @isOptional()
  @isString()
  @description('Their role on `server` (listRoles shows the roles of each server)')
  role?: string

  @isOptional()
  @isString()
  @description('Server for `role`. Default: this server')
  server?: string

  @isOptional()
  @isArray()
  @description(
    'A role on several servers at once, as "server:role" items (e.g. ["pedidos:lector"]). Replaces role/server',
  )
  roles?: string[]

  @isOptional()
  @isNumber()
  @min(1)
  @max(30)
  @description('Days until the link expires. Default: 7')
  days?: number
}

export class ConfirmTeammateArgs {
  @isString()
  @isNotEmpty()
  @description('The code the person got after registering their passkey, like K7P-4QX')
  code!: string
}

export class TeammateArgs {
  @isString()
  @isNotEmpty()
  @description("The member's email")
  email!: string
}

export class SetRoleArgs {
  @isString()
  @isNotEmpty()
  @description("The member's email")
  email!: string

  @isString()
  @isNotEmpty()
  @description('The role (listRoles shows the roles of each server)')
  role!: string

  @isOptional()
  @isString()
  @description('Server name. Default: this server')
  server?: string
}

export class RevokeAccessArgs {
  @isString()
  @isNotEmpty()
  @description("The member's email")
  email!: string

  @isOptional()
  @isString()
  @description('Server name. Default: this server')
  server?: string
}

export class SetTeamRoleArgs {
  @isString()
  @isNotEmpty()
  @description("The member's email")
  email!: string

  @isString()
  @isIn(['admin', 'owner', 'none'])
  @description("'admin', 'none' to take it back, or 'owner' to hand over ownership")
  teamRole!: 'admin' | 'owner' | 'none'
}

/**
 * The team's administration, added by the framework to every server with
 * `@mcpTeam`. Only owners and admins see them (`team:manage`); every change
 * asks for confirmation with an empty form.
 */
@injectable()
@tools()
export class McpTeamAdminTools {
  constructor(
    private readonly teammate: McpTeammate,
    private readonly request: McpRequestContext,
    private readonly membership: TeamMembership,
    private readonly invitations: TeamInvitations,
    private readonly registry: McpTeamRegistry,
    private readonly config: McpTeamConfig,
  ) {}

  /** What the confirmation forms say, in the team's language (`MCP_TEAMS_LANGUAGE`). */
  private get say() {
    return this.config.messages.confirm
  }

  private async actor(): Promise<TeamMember> {
    const member = await this.membership.findActiveById(this.teammate.id)
    if (!member?.teamRole) throw new TeamAdminError('Only an owner or an admin can do this')
    return member
  }

  /** Ask before changing anything. `undefined` means go ahead; a string is the answer to return. */
  private async confirm(message: string, key: string): Promise<string | undefined> {
    if (!this.request.canElicit()) return NO_FORMS
    const answer = await this.request.elicit(McpTeamConfirmation, {
      message: `${message} ${this.say.hint}`,
      key,
    })
    return answer.action === 'accept' ? undefined : 'Cancelled: nothing was changed'
  }

  private serverOrCurrent(server: string | undefined): string {
    return server?.trim() || this.teammate.server
  }

  @description(
    'Invite a person to the team by email, with a role on one or more servers. Returns the ' +
      'link to send them. Who registers with a passkey gets a code to give you: confirm it ' +
      'with confirmTeammate.',
  )
  @toolOptions({ title: title('inviteTeammate') })
  @mcpScopes(TEAM_MANAGE)
  async inviteTeammate(args: InviteTeammateArgs) {
    const actor = await this.actor()
    let roles: Record<string, string>
    if (args.roles && args.roles.length > 0) {
      roles = {}
      for (const item of args.roles) {
        const [server, role] = String(item)
          .split(':')
          .map((part) => part.trim())
        if (!server || !role) throw new TeamAdminError(`'${item}' is not "server:role"`)
        roles[server] = role
      }
    } else {
      if (!args.role) throw new TeamAdminError('Give the person a role (role, or roles per server)')
      roles = { [this.serverOrCurrent(args.server)]: args.role }
    }
    const { invitation, link } = await this.invitations.create({
      email: args.email,
      name: args.name,
      roles,
      createdBy: actor.id,
      days: args.days,
    })
    const who = invitation.name ? `${invitation.name} <${invitation.email}>` : invitation.email
    const what = Object.entries(roles)
      .map(([server, role]) => `${role} on ${server}`)
      .join(', ')
    return [
      `Invitation for ${who} (${what}), valid until ${invitation.expiresAt.toISOString()}.`,
      `Send them this link: ${link}`,
      'When they register their passkey, the page gives them a short code. They pass it to ' +
        'you (in person, by phone or in the company chat) and you confirm it with ' +
        'confirmTeammate. The link stays valid until you confirm someone.',
    ].join('\n\n')
  }

  @description(
    'Confirm that a passkey registration is the invited person, with the code they gave you',
  )
  @toolOptions({ title: title('confirmTeammate') })
  @mcpScopes(TEAM_MANAGE)
  async confirmTeammate(args: ConfirmTeammateArgs) {
    const actor = await this.actor()
    const pending = await this.invitations.pendingByCode(args.code)
    const { invitation, request } = pending
    // Only member invitations wait for a confirmation, and they always name an email.
    const email = invitation.email ?? ''
    const who = invitation.name ? `${invitation.name} <${email}>` : email
    const roles = Object.entries(invitation.roles)
      .map(([server, role]) => `${role} on ${server}`)
      .join(', ')
    const declined = await this.confirm(
      this.say.teammate({
        who,
        device: request.device,
        registeredAt: request.createdAt,
        roles: Object.entries(invitation.roles).flatMap(([server, role]) =>
          role ? [{ server, role }] : [],
        ),
      }),
      `confirm-${request.id}`,
    )
    if (declined) return declined
    const member = await this.invitations.confirm(pending, actor)
    return `${member.email} joined the team (${roles}). Their page now shows how to connect their agent.`
  }

  @description("List the team's members, their role on each server and how they sign in")
  @toolOptions({ title: title('listTeammates'), readOnly: true })
  @mcpScopes(TEAM_MANAGE)
  async listTeammates() {
    await this.actor()
    return { members: await this.membership.list() }
  }

  @description('List open invitations and the registrations waiting for confirmation')
  @toolOptions({ title: title('listInvitations'), readOnly: true })
  @mcpScopes(TEAM_MANAGE)
  async listInvitations() {
    await this.actor()
    const open = await this.invitations.open()
    return {
      invitations: open.map(({ invitation, pending }) => ({
        email: invitation.email,
        ...(invitation.name ? { name: invitation.name } : {}),
        roles: invitation.roles,
        expiresAt: invitation.expiresAt.toISOString(),
        waitingForConfirmation: pending.map((request) => ({
          registeredAt: request.createdAt.toISOString(),
          ...(request.device ? { device: request.device } : {}),
        })),
      })),
    }
  }

  @description("Revoke a person's open invitation, so its link stops working")
  @toolOptions({ title: title('revokeInvitation'), destructive: true })
  @mcpScopes(TEAM_MANAGE)
  async revokeInvitation(args: TeammateArgs) {
    await this.actor()
    const declined = await this.confirm(
      this.say.revokeInvitation({ email: args.email }),
      `revoke-invitation-${args.email}`,
    )
    if (declined) return declined
    const count = await this.invitations.revoke(args.email)
    return count > 0
      ? `Invitation for ${args.email} revoked`
      : `${args.email} had no open invitation`
  }

  @description('Give a member a role on a server, or change it. Applies on their next request')
  @toolOptions({ title: title('setRole') })
  @mcpScopes(TEAM_MANAGE)
  async setRole(args: SetRoleArgs) {
    const actor = await this.actor()
    const server = this.serverOrCurrent(args.server)
    this.membership.validateRole(server, args.role)
    const target = await this.membership.member(args.email)
    const current = await this.membership.currentRole(target.id, server)
    if (current === args.role) return `${target.email} is already ${args.role} on ${server}`
    const declined = await this.confirm(
      this.say.setRole({ email: target.email, role: args.role, server, current }),
      `set-role-${target.id}-${server}`,
    )
    if (declined) return declined
    await this.membership.setRole(actor, args.email, server, args.role)
    return `${target.email} is now ${args.role} on ${server}`
  }

  @description("Take away a member's role on a server, and with it their access to it")
  @toolOptions({ title: title('revokeAccess'), destructive: true })
  @mcpScopes(TEAM_MANAGE)
  async revokeAccess(args: RevokeAccessArgs) {
    const actor = await this.actor()
    const server = this.serverOrCurrent(args.server)
    const target = await this.membership.member(args.email)
    const declined = await this.confirm(
      this.say.revokeAccess({ email: target.email, server }),
      `revoke-access-${target.id}-${server}`,
    )
    if (declined) return declined
    const revoked = await this.membership.revokeAccess(actor, args.email, server)
    return revoked
      ? `${target.email} no longer has access to ${server}`
      : `${target.email} had no role on ${server}`
  }

  @description('Remove a member from the team: every server, session and token')
  @toolOptions({ title: title('removeTeammate'), destructive: true })
  @mcpScopes(TEAM_MANAGE)
  async removeTeammate(args: TeammateArgs) {
    const actor = await this.actor()
    const target = await this.membership.member(args.email)
    const declined = await this.confirm(
      this.say.removeTeammate({ email: target.email }),
      `remove-${target.id}`,
    )
    if (declined) return declined
    await this.membership.remove(actor, args.email)
    return `${target.email} was removed from the team`
  }

  @description("Owner only: make a member an admin, take it back ('none'), or hand over ownership")
  @toolOptions({ title: title('setTeamRole') })
  @mcpScopes(TEAM_MANAGE)
  async setTeamRole(args: SetTeamRoleArgs) {
    const actor = await this.actor()
    if (actor.teamRole !== 'owner') throw new TeamAdminError('Only the owner can change team roles')
    const target = await this.membership.member(args.email)
    const message =
      args.teamRole === 'owner'
        ? this.say.handOverOwnership({ email: target.email })
        : args.teamRole === 'admin'
          ? this.say.makeAdmin({ email: target.email })
          : this.say.removeAdmin({ email: target.email })
    const declined = await this.confirm(message, `team-role-${target.id}-${args.teamRole}`)
    if (declined) return declined
    await this.membership.setTeamRole(actor, args.email, args.teamRole)
    return args.teamRole === 'none'
      ? `${target.email} is no longer an admin`
      : `${target.email} is now ${args.teamRole} of the team`
  }

  @description(
    'List the servers of the team, their roles with permissions, what the described permissions allow, and how people sign in',
  )
  @toolOptions({ title: title('listRoles'), readOnly: true })
  @mcpScopes(TEAM_MANAGE)
  async listRoles() {
    return {
      servers: this.registry.all().map((server) => ({
        name: server.name,
        ...(server.title ? { title: server.title } : {}),
        url: server.resource,
        signIn: server.sources,
        roles: Object.fromEntries(server.roles),
        ...(server.permissions.size > 0
          ? { permissions: Object.fromEntries(server.permissions) }
          : {}),
      })),
    }
  }
}
