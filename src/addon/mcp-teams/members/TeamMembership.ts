import { AuditLog } from '@/core/audit'
import { CustomError } from '@/core/error'
import { container, injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { McpChangeBus } from '@/feature/mcp'
import { McpTeamRegistry } from '../McpTeamRegistry'
import { TeamOAuthServer } from '../oauth/TeamOAuthServer'
import { type ITeamPasskeyCredential, TeamPasskey, TeamPasskeyRepository } from './TeamPasskey'
import { TeamIdentity, TeamIdentityRepository } from './TeamIdentity'
import { TeamMember, type TeamEmailCheck, type TeamRole } from './TeamMember'
import { TeamMemberRepository } from './TeamMemberRepository'
import { TeamMemberRole } from './TeamMemberRole'
import { TeamMemberRoleRepository } from './TeamMemberRoleRepository'

const logger = new Logger('wabot:mcp-teams')

/**
 * A refusal of an administration request, with a message for the admin. A 4xx:
 * the agent that called the tool reads the message, also in production.
 */
export class TeamAdminError extends CustomError {
  constructor(message: string) {
    super({ httpCode: 400, message })
    this.name = 'TeamAdminError'
  }
}

export interface ITeamMemberSummary {
  id: string
  email: string
  name?: string
  teamRole?: TeamRole
  /** Server name → role. */
  roles: Record<string, string>
  signIns: { source: string; lastLoginAt?: string; device?: string }[]
  lastSeenAt?: string
}

/** Record a team event in the audit log, if the app has one. */
export async function auditTeam(action: string, target: string, data?: Record<string, unknown>) {
  if (!container.isRegistered(AuditLog, true)) return
  try {
    await container.resolve(AuditLog).record({ stream: 'team', action, target, data })
  } catch (err) {
    logger.warn(`Could not audit ${action}: ${(err as Error).message}`)
  }
}

/** Members, their roles and their sign-in methods: what the administration tools change. */
@injectable()
export class TeamMembership {
  constructor(
    private readonly members: TeamMemberRepository,
    private readonly roles: TeamMemberRoleRepository,
    private readonly identities: TeamIdentityRepository,
    private readonly passkeys: TeamPasskeyRepository,
    private readonly registry: McpTeamRegistry,
    private readonly oauth: TeamOAuthServer,
    private readonly changes: McpChangeBus,
  ) {}

  async findActive(email: string): Promise<TeamMember | undefined> {
    const member = await this.members.findOneByEmail(TeamMember.normalizeEmail(email))
    return member?.isActive ? member : undefined
  }

  async findActiveById(id: string): Promise<TeamMember | undefined> {
    const member = await this.members.find(id)
    return member?.isActive ? member : undefined
  }

  async hasOwner(): Promise<boolean> {
    return (await this.members.findByTeamRole('owner')).some((member) => member.isActive)
  }

  /**
   * Add a person with a passkey: a new member, or a removed one coming back
   * with the same email. Roles are given by server name.
   */
  async addWithPasskey(input: {
    email: string
    name?: string
    emailCheckedBy: TeamEmailCheck
    teamRole?: TeamRole
    roles: Record<string, string>
    credential: ITeamPasskeyCredential
    device?: string
    timeZone?: string
    assignedBy?: string
  }): Promise<TeamMember> {
    const email = TeamMember.normalizeEmail(input.email)
    let member = await this.members.findOneByEmail(email)
    if (member?.isActive) throw new TeamAdminError(`${email} is already a member of the team`)
    if (member) {
      member.rejoin({ name: input.name, emailCheckedBy: input.emailCheckedBy })
      member.setTeamRole(input.teamRole)
      member.setTimeZone(input.timeZone)
      await this.members.update(member)
    } else {
      member = new TeamMember({
        email,
        name: input.name,
        emailCheckedBy: input.emailCheckedBy,
        status: 'active',
        attributes: {},
        ...(input.teamRole ? { teamRole: input.teamRole } : {}),
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      })
      await this.members.create(member)
    }
    for (const [server, role] of Object.entries(input.roles)) {
      await this.assignRole(member, server, role, input.assignedBy)
    }
    await this.passkeys.create(
      new TeamPasskey({ memberId: member.id, ...input.credential, device: input.device }),
    )
    await this.identities.create(
      new TeamIdentity({
        memberId: member.id,
        source: 'passkey',
        subject: input.credential.credentialId,
        details: input.device ? { device: input.device } : {},
        lastLoginAt: Date.now(),
      }),
    )
    await auditTeam('member_joined', member.id, { email, roles: input.roles })
    return member
  }

  private async assignRole(member: TeamMember, server: string, role: string, by?: string) {
    const existing = await this.roles.findOneByMemberIdAndServer(member.id, server)
    if (existing) {
      existing.change(role, by)
      await this.roles.update(existing)
    } else {
      await this.roles.create(
        new TeamMemberRole({ memberId: member.id, server, role, assignedBy: by }),
      )
    }
  }

  /** Throw unless `actor` may manage `target`: admins manage everyone but the owner and other admins. */
  private assertCanManage(actor: TeamMember, target: TeamMember): void {
    if (actor.teamRole === 'owner') return
    if (actor.teamRole !== 'admin')
      throw new TeamAdminError('Only an owner or an admin can do this')
    if (target.id !== actor.id && target.teamRole) {
      throw new TeamAdminError(
        `Only the owner can change ${target.email}, who is ${target.teamRole}`,
      )
    }
  }

  async member(email: string): Promise<TeamMember> {
    const member = await this.findActive(email)
    if (!member) throw new TeamAdminError(`${email} is not a member of the team`)
    return member
  }

  validateRole(server: string, role: string): void {
    const definition = this.registry.get(server)
    if (!definition) {
      const names = this.registry.all().map((s) => s.name)
      throw new TeamAdminError(`There is no server '${server}'. Servers: ${names.join(', ')}`)
    }
    if (!definition.roles.has(role)) {
      throw new TeamAdminError(
        `${server} has no role '${role}'. Roles: ${[...definition.roles.keys()].join(', ')}`,
      )
    }
  }

  async setRole(
    actor: TeamMember,
    email: string,
    server: string,
    role: string,
  ): Promise<TeamMember> {
    this.validateRole(server, role)
    const target = await this.member(email)
    this.assertCanManage(actor, target)
    await this.assignRole(target, server, role, actor.id)
    await auditTeam('role_set', target.id, { server, role })
    await this.toolsChanged(target.id, server)
    return target
  }

  /**
   * What a member may use changed (on `server`, or everywhere): their agents
   * listening for it list the tools again, without reconnecting.
   */
  private async toolsChanged(memberId: string, server?: string): Promise<void> {
    const path = server ? this.registry.get(server)?.path : undefined
    try {
      await this.changes.publish({
        type: 'tools-list-changed',
        subject: memberId,
        ...(path ? { server: path } : {}),
      })
    } catch (err) {
      // A hint: the change is saved and applies on the next request anyway.
      logger.warn('Could not notify the tools change', err)
    }
  }

  async currentRole(memberId: string, server: string): Promise<string | undefined> {
    return (await this.roles.findOneByMemberIdAndServer(memberId, server))?.role
  }

  async revokeAccess(actor: TeamMember, email: string, server: string): Promise<boolean> {
    const target = await this.member(email)
    this.assertCanManage(actor, target)
    const assignment = await this.roles.findOneByMemberIdAndServer(target.id, server)
    if (!assignment) return false
    await this.roles.delete(assignment)
    await this.oauth.revokeMember(target.id, server)
    await auditTeam('access_revoked', target.id, { server })
    await this.toolsChanged(target.id, server)
    return true
  }

  async remove(actor: TeamMember, email: string): Promise<TeamMember> {
    const target = await this.member(email)
    if (target.teamRole === 'owner') {
      throw new TeamAdminError(
        'The owner cannot be removed: transfer ownership first (setTeamRole)',
      )
    }
    this.assertCanManage(actor, target)
    target.remove()
    await this.members.update(target)
    for (const assignment of await this.roles.findByMemberId(target.id)) {
      await this.roles.delete(assignment)
    }
    for (const passkey of await this.passkeys.findByMemberId(target.id)) {
      await this.passkeys.delete(passkey)
    }
    for (const identity of await this.identities.findByMemberId(target.id)) {
      await this.identities.delete(identity)
    }
    await this.oauth.revokeMember(target.id)
    await auditTeam('member_removed', target.id, { email: target.email })
    await this.toolsChanged(target.id)
    return target
  }

  /**
   * Owner only: make someone an admin, take it back, or hand over ownership
   * (the old owner becomes an admin; there is always exactly one owner).
   */
  async setTeamRole(
    actor: TeamMember,
    email: string,
    teamRole: TeamRole | 'none',
  ): Promise<TeamMember> {
    if (actor.teamRole !== 'owner') throw new TeamAdminError('Only the owner can change team roles')
    const target = await this.member(email)
    if (target.id === actor.id) {
      throw new TeamAdminError('To stop being the owner, make someone else the owner')
    }
    if (teamRole === 'owner') {
      actor.setTeamRole('admin')
      await this.members.update(actor)
    }
    target.setTeamRole(teamRole === 'none' ? undefined : teamRole)
    await this.members.update(target)
    await auditTeam('team_role_set', target.id, { teamRole })
    await this.toolsChanged(target.id)
    if (teamRole === 'owner') await this.toolsChanged(actor.id)
    return target
  }

  async list(): Promise<ITeamMemberSummary[]> {
    const members = await this.members.findByStatus('active')
    const summaries: ITeamMemberSummary[] = []
    for (const member of members) {
      const roles = Object.fromEntries(
        (await this.roles.findByMemberId(member.id)).map((r) => [r.server, r.role]),
      )
      const identities = await this.identities.findByMemberId(member.id)
      summaries.push({
        id: member.id,
        email: member.email,
        ...(member.name ? { name: member.name } : {}),
        ...(member.teamRole ? { teamRole: member.teamRole } : {}),
        roles,
        signIns: identities.map((identity) => ({
          source: identity.source,
          ...(identity.lastLoginAt ? { lastLoginAt: identity.lastLoginAt.toISOString() } : {}),
          ...(typeof identity.details.device === 'string'
            ? { device: identity.details.device }
            : {}),
        })),
        ...(member.lastSeenAt ? { lastSeenAt: member.lastSeenAt.toISOString() } : {}),
      })
    }
    return summaries
  }

  /** The time zone of the browser a member just signed in with, if it changed. */
  async signedInFrom(member: TeamMember, timeZone: string | undefined): Promise<void> {
    if (member.setTimeZone(timeZone)) await this.members.update(member)
  }

  /** Verify-side bookkeeping after a passkey sign-in. */
  async passkeyUsed(passkey: TeamPasskey, counter: number): Promise<void> {
    passkey.used(counter)
    await this.passkeys.update(passkey)
    const identity = await this.identities.findOneBySourceAndSubject(
      'passkey',
      passkey.credentialId,
    )
    if (identity) {
      identity.touch()
      await this.identities.update(identity)
    }
    await auditTeam('signed_in', passkey.memberId, { source: 'passkey' })
  }
}
