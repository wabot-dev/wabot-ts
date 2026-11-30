import { CrudRepository } from '@/core/repository'
import { Entity, type IEntityData } from '@/core/entity'
import { query, repository } from '@/feature/repository'

export type TeamRefreshTokenStatus = 'active' | 'rotated' | 'revoked'

/** A refresh token dies after 30 days without use. */
export const REFRESH_IDLE_SECONDS = 30 * 24 * 60 * 60

export interface ITeamRefreshTokenData extends IEntityData {
  tokenHash: string
  /** Every token rotated from the same code shares it; a replay revokes them all. */
  familyId: string
  clientId: string
  memberId: string
  server: string
  scope: string[]
  status: TeamRefreshTokenStatus
  lastUsedAt: number
  /** Absolute limit, for sources with `maxSessionAge`. */
  sessionExpiresAt?: number
}

/** An opaque, rotating refresh token, stored as a hash. */
export class TeamRefreshToken extends Entity<ITeamRefreshTokenData> {
  get familyId(): string {
    return this.data.familyId
  }

  get clientId(): string {
    return this.data.clientId
  }

  get memberId(): string {
    return this.data.memberId
  }

  get server(): string {
    return this.data.server
  }

  get scope(): string[] {
    return this.data.scope
  }

  get status(): TeamRefreshTokenStatus {
    return this.data.status
  }

  get sessionExpiresAt(): number | undefined {
    return this.data.sessionExpiresAt
  }

  get lastUsedAt(): Date {
    return new Date(this.data.lastUsedAt)
  }

  isExpired(now = Date.now()): boolean {
    if (this.data.sessionExpiresAt !== undefined && now >= this.data.sessionExpiresAt) return true
    return now >= this.data.lastUsedAt + REFRESH_IDLE_SECONDS * 1000
  }

  rotate(): void {
    this.data.status = 'rotated'
  }

  revoke(): void {
    this.data.status = 'revoked'
  }
}

@repository({ schema: 'wabot', table: 'team_refresh_token', constructor: TeamRefreshToken })
export class TeamRefreshTokenRepository extends CrudRepository<TeamRefreshToken> {
  @query() declare findOneByTokenHash: (tokenHash: string) => Promise<TeamRefreshToken | null>
  @query() declare findByFamilyId: (familyId: string) => Promise<TeamRefreshToken[]>
  @query() declare findByMemberIdAndStatus: (
    memberId: string,
    status: TeamRefreshTokenStatus,
  ) => Promise<TeamRefreshToken[]>
}
