import { injectable } from '@/core/injection'
import { TeamMember, type TeamRole } from './members/TeamMember'
import { TeamMemberRepository } from './members/TeamMemberRepository'
import { TeamMemberRoleRepository } from './members/TeamMemberRoleRepository'

/** A member of the team, as the app sees them: who they are and their role on each server. */
export interface IMcpTeamPerson {
  id: string
  /** Lower-cased. */
  email: string
  name?: string
  /** `owner` or `admin`; absent for everyone else. */
  teamRole?: TeamRole
  /** Server name → their role on it. A server they have no role on is absent. */
  roles: Record<string, string>
  /** IANA time zone of their browser, as `McpTeammate.timeZone`. */
  timeZone?: string
}

/**
 * Who is on the team, for the app's own code: assign a task to "ana@acme.co",
 * show emails instead of member ids, list who can be picked. Only active
 * members; inject it in a `@tools` class or a service. Changing the team is
 * the administration tools' job, not this.
 */
@injectable()
export class McpTeamDirectory {
  constructor(
    private readonly members: TeamMemberRepository,
    private readonly roles: TeamMemberRoleRepository,
  ) {}

  /** Every active member. */
  async list(): Promise<IMcpTeamPerson[]> {
    const members = await this.members.findByStatus('active')
    return Promise.all(members.map((member) => this.person(member)))
  }

  /** The active member with this email (any case), if there is one. */
  async byEmail(email: string): Promise<IMcpTeamPerson | undefined> {
    const member = await this.members.findOneByEmail(TeamMember.normalizeEmail(email))
    return member?.isActive ? this.person(member) : undefined
  }

  /** The active member with this id (`McpTeammate.id`), if there is one. */
  async byId(id: string): Promise<IMcpTeamPerson | undefined> {
    const member = await this.members.find(id)
    return member?.isActive ? this.person(member) : undefined
  }

  private async person(member: TeamMember): Promise<IMcpTeamPerson> {
    const roles = await this.roles.findByMemberId(member.id)
    return {
      id: member.id,
      email: member.email,
      ...(member.name ? { name: member.name } : {}),
      ...(member.teamRole ? { teamRole: member.teamRole } : {}),
      roles: Object.fromEntries(roles.map((role) => [role.server, role.role])),
      ...(member.timeZone ? { timeZone: member.timeZone } : {}),
    }
  }
}
