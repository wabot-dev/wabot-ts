import { CrudRepository } from '@/core/repository'
import { Entity, type IEntityData } from '@/core/entity'
import { query, repository } from '@/feature/repository'
import { randomToken } from '../util'

export type TeamAuthorizationStatus = 'pending' | 'approved' | 'used' | 'denied'

export interface ITeamAuthorizationData extends IEntityData {
  status: TeamAuthorizationStatus
  clientId: string
  clientName?: string
  redirectUri: string
  state?: string
  codeChallenge: string
  /** Name of the `@mcpServer` the token is for. */
  server: string
  /** The scopes the client asked for (informational: the role decides). */
  scope: string[]
  /** The browser session that started it: only that session can finish it. */
  sessionId: string
  memberId?: string
  /** SHA-256 of the authorization code, once approved. */
  codeHash?: string
  /** Pending: when the request expires. Approved: when the code expires. */
  expiresAt: number
  /** Refresh-token family issued with the code: revoked if the code is replayed. */
  familyId?: string
}

/** Ten minutes to sign in and consent. */
export const AUTHORIZATION_REQUEST_SECONDS = 10 * 60
/** Authorization codes are single-use and live 60 seconds. */
export const AUTHORIZATION_CODE_SECONDS = 60

/**
 * A `/authorize` request while the person signs in and consents, and then its
 * authorization code until the client redeems it. Its id is the random handle
 * the pages get as `?request=`.
 */
export class TeamAuthorization extends Entity<ITeamAuthorizationData> {
  get status(): TeamAuthorizationStatus {
    return this.data.status
  }

  get clientId(): string {
    return this.data.clientId
  }

  get clientName(): string | undefined {
    return this.data.clientName
  }

  get redirectUri(): string {
    return this.data.redirectUri
  }

  get state(): string | undefined {
    return this.data.state
  }

  get codeChallenge(): string {
    return this.data.codeChallenge
  }

  get server(): string {
    return this.data.server
  }

  get scope(): string[] {
    return this.data.scope
  }

  get sessionId(): string {
    return this.data.sessionId
  }

  get memberId(): string | undefined {
    return this.data.memberId
  }

  get familyId(): string | undefined {
    return this.data.familyId
  }

  isExpired(now = Date.now()): boolean {
    return now >= this.data.expiresAt
  }

  rebind(sessionId: string): void {
    this.data.sessionId = sessionId
  }

  approve(memberId: string, codeHash: string, now = Date.now()): void {
    this.data.status = 'approved'
    this.data.memberId = memberId
    this.data.codeHash = codeHash
    this.data.expiresAt = now + AUTHORIZATION_CODE_SECONDS * 1000
  }

  deny(): void {
    this.data.status = 'denied'
  }

  redeem(familyId: string): void {
    this.data.status = 'used'
    this.data.familyId = familyId
  }
}

@repository({
  schema: 'wabot',
  table: 'team_authorization',
  constructor: TeamAuthorization,
  id: () => randomToken(24),
})
export class TeamAuthorizationRepository extends CrudRepository<TeamAuthorization> {
  @query() declare findOneByCodeHash: (codeHash: string) => Promise<TeamAuthorization | null>
}
