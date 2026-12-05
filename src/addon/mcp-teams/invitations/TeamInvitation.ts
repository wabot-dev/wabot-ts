import { CrudRepository } from '@/core/repository'
import { Entity, type IEntityData } from '@/core/entity'
import { query, repository } from '@/feature/repository'

export type TeamInvitationStatus = 'open' | 'used' | 'revoked'

export interface ITeamInvitationData extends IEntityData {
  /** SHA-256 of the link's token; the token itself is never stored. */
  tokenHash: string
  /** `owner`: the first-start link that makes its user the owner. */
  kind: 'member' | 'owner'
  /** Who is invited (lower-cased). Absent only on the owner link. */
  email?: string
  name?: string
  /** Server name → role. */
  roles: Record<string, string>
  /** Member id of the admin who invited. */
  createdBy?: string
  expiresAt: number
  status: TeamInvitationStatus
  usedBy?: string
  usedAt?: number
  revokedAt?: number
}

/** A link for one person to join the team, with a role on one or more servers. */
export class TeamInvitation extends Entity<ITeamInvitationData> {
  get tokenHash(): string {
    return this.data.tokenHash
  }

  get kind(): 'member' | 'owner' {
    return this.data.kind
  }

  get email(): string | undefined {
    return this.data.email
  }

  get name(): string | undefined {
    return this.data.name
  }

  get roles(): Record<string, string> {
    return this.data.roles
  }

  get createdBy(): string | undefined {
    return this.data.createdBy
  }

  get expiresAt(): Date {
    return new Date(this.data.expiresAt)
  }

  get status(): TeamInvitationStatus {
    return this.data.status
  }

  isExpired(now = Date.now()): boolean {
    return now >= this.data.expiresAt
  }

  /** Open and not expired: the only state in which it can be used. */
  isUsable(now = Date.now()): boolean {
    return this.data.status === 'open' && !this.isExpired(now)
  }

  use(memberId: string, now = Date.now()): void {
    this.data.status = 'used'
    this.data.usedBy = memberId
    this.data.usedAt = now
  }

  revoke(now = Date.now()): void {
    this.data.status = 'revoked'
    this.data.revokedAt = now
  }
}

@repository({
  schema: 'wabot',
  table: 'team_invitation',
  constructor: TeamInvitation,
  audit: { stream: 'team' },
})
export class TeamInvitationRepository extends CrudRepository<TeamInvitation> {
  @query() declare findOneByTokenHash: (tokenHash: string) => Promise<TeamInvitation | null>
  @query() declare findByStatus: (status: TeamInvitationStatus) => Promise<TeamInvitation[]>
  @query() declare findByKindAndStatus: (
    kind: 'member' | 'owner',
    status: TeamInvitationStatus,
  ) => Promise<TeamInvitation[]>
  @query() declare findByEmailAndStatus: (
    email: string,
    status: TeamInvitationStatus,
  ) => Promise<TeamInvitation[]>
}
