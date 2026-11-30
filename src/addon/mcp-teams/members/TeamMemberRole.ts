import { Entity, type IEntityData } from '@/core/entity'

export interface ITeamMemberRoleData extends IEntityData {
  memberId: string
  /** `name` of the `@mcpServer`: the stable id roles are stored under. */
  server: string
  /** One of the roles that server's `@mcpTeam` defines. */
  role: string
  /** Member id of the admin who gave it. */
  assignedBy?: string
}

/** A member's role on one server. Only an admin gives one; there are no defaults. */
export class TeamMemberRole extends Entity<ITeamMemberRoleData> {
  get memberId(): string {
    return this.data.memberId
  }

  get server(): string {
    return this.data.server
  }

  get role(): string {
    return this.data.role
  }

  get assignedBy(): string | undefined {
    return this.data.assignedBy
  }

  change(role: string, assignedBy?: string): void {
    this.data.role = role
    this.data.assignedBy = assignedBy
  }
}
