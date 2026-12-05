import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { type IMcpTeamServer } from './McpTeamRegistry'
import { TEAM_MANAGE } from './McpTeammate'
import { type TeamMember } from './members/TeamMember'
import { TeamMemberRepository } from './members/TeamMemberRepository'
import { TeamMemberRoleRepository } from './members/TeamMemberRoleRepository'

const logger = new Logger('wabot:mcp-teams')

export interface ITeamAccess {
  member: TeamMember
  /** Role on the server; absent for an owner or admin without one. */
  role?: string
  permissions: string[]
}

/** What a member may do on a server, read from the store every time (no cache). */
@injectable()
export class TeamAccess {
  constructor(
    private readonly members: TeamMemberRepository,
    private readonly roles: TeamMemberRoleRepository,
  ) {}

  /** The member's access to `server`, or `undefined` if they are gone or have no role there. */
  async of(memberId: string, server: IMcpTeamServer): Promise<ITeamAccess | undefined> {
    const member = await this.members.find(memberId)
    if (!member || !member.isActive) return undefined
    return this.forMember(member, server)
  }

  async isMember(memberId: string): Promise<boolean> {
    return !!(await this.members.find(memberId))?.isActive
  }

  async forMember(member: TeamMember, server: IMcpTeamServer): Promise<ITeamAccess | undefined> {
    const assignment = await this.roles.findOneByMemberIdAndServer(member.id, server.name)
    let role = assignment?.role
    if (role !== undefined && !server.roles.has(role)) {
      logger.warn(
        `Member ${member.id} has the role '${role}', which ${server.name} no longer defines`,
      )
      role = undefined
    }
    if (role === undefined && !member.teamRole) return undefined
    const permissions =
      member.teamRole === 'owner'
        ? [
            ...[...server.roles.values()].flat(),
            ...server.permissions.keys(),
            ...server.scopes,
            TEAM_MANAGE,
          ]
        : [
            ...(role !== undefined ? server.roles.get(role)! : []),
            ...(member.teamRole === 'admin' ? [TEAM_MANAGE] : []),
          ]
    return { member, role, permissions: [...new Set(permissions)] }
  }
}
