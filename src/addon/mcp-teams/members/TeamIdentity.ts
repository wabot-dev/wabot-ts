import { CrudRepository } from '@/core/repository'
import { Entity, type IEntityData } from '@/core/entity'
import { query, repository } from '@/feature/repository'
import { type TeamAttributes } from './TeamMember'

export interface ITeamIdentityData extends IEntityData {
  memberId: string
  /** `passkey`, `google`, `github`… */
  source: string
  /** Stable id at the source: a credential id, an OIDC `sub`, a numeric GitHub id. */
  subject: string
  /** What the source said about the person (email, display name…). */
  details: TeamAttributes
  lastLoginAt?: number
}

/** One way a member signs in. A member can have several. */
export class TeamIdentity extends Entity<ITeamIdentityData> {
  get memberId(): string {
    return this.data.memberId
  }

  get source(): string {
    return this.data.source
  }

  get subject(): string {
    return this.data.subject
  }

  get details(): TeamAttributes {
    return this.data.details
  }

  get lastLoginAt(): Date | undefined {
    return this.data.lastLoginAt ? new Date(this.data.lastLoginAt) : undefined
  }

  touch(now = Date.now()): void {
    this.data.lastLoginAt = now
  }
}

@repository({ schema: 'wabot', table: 'team_identity', constructor: TeamIdentity })
export class TeamIdentityRepository extends CrudRepository<TeamIdentity> {
  @query() declare findOneBySourceAndSubject: (
    source: string,
    subject: string,
  ) => Promise<TeamIdentity | null>
  @query() declare findByMemberId: (memberId: string) => Promise<TeamIdentity[]>
}
