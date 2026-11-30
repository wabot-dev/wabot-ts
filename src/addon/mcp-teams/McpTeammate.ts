import { type TeamAttributes, type TeamRole } from './members/TeamMember'

/** The permission the team's administration tools ask for: `owner` and `admin` have it. */
export const TEAM_MANAGE = 'team:manage'

export interface IMcpTeammateData {
  id: string
  /** Name of the `@mcpServer` answering the request. */
  server: string
  email: string
  name?: string
  /** Role on the server answering the request; absent for an owner or admin without one. */
  role?: string
  teamRole?: TeamRole
  /** What the member may do on this server, from the current role. */
  permissions: readonly string[]
  attributes: TeamAttributes
}

/**
 * Who is calling a server protected by `@mcpTeam`, read fresh on every
 * request: inject it in a `@tools` class. The framework says who and with
 * which role; rules about the data ("Ana only sees her region") are the app's.
 */
export class McpTeammate {
  constructor(private readonly data: IMcpTeammateData) {}

  get id(): string {
    return this.data.id
  }

  /** Name of the `@mcpServer` answering the request. */
  get server(): string {
    return this.data.server
  }

  get email(): string {
    return this.data.email
  }

  get name(): string | undefined {
    return this.data.name
  }

  get role(): string | undefined {
    return this.data.role
  }

  get teamRole(): TeamRole | undefined {
    return this.data.teamRole
  }

  get permissions(): readonly string[] {
    return this.data.permissions
  }

  get attributes(): TeamAttributes {
    return this.data.attributes
  }

  can(permission: string): boolean {
    return this.data.permissions.includes(permission)
  }
}
