import { CrudRepository } from '@/core/repository'
import { Entity, type IEntityData } from '@/core/entity'
import { query, repository } from '@/feature/repository'
import { type ITeamPasskeyCredential } from '../members/TeamPasskey'

export type TeamJoinRequestStatus = 'pending' | 'confirmed' | 'rejected'

export interface ITeamJoinRequestData extends IEntityData {
  invitationId: string
  /** SHA-256 of the normalized code the person passes to the admin. */
  codeHash: string
  credential: ITeamPasskeyCredential
  /** "Chrome on macOS", shown to the admin who confirms. */
  device?: string
  /** The browser's IANA time zone: the member gets it once confirmed. */
  timeZone?: string
  /** The browser session that registered: it is signed in once an admin confirms. */
  sessionId: string
  status: TeamJoinRequestStatus
  memberId?: string
  decidedBy?: string
  decidedAt?: number
}

/**
 * A passkey registered with an invitation, waiting for an admin to confirm,
 * with the code the person got, that it is the invited person.
 */
export class TeamJoinRequest extends Entity<ITeamJoinRequestData> {
  get invitationId(): string {
    return this.data.invitationId
  }

  get codeHash(): string {
    return this.data.codeHash
  }

  get credential(): ITeamPasskeyCredential {
    return this.data.credential
  }

  get device(): string | undefined {
    return this.data.device
  }

  get timeZone(): string | undefined {
    return this.data.timeZone
  }

  get sessionId(): string {
    return this.data.sessionId
  }

  get status(): TeamJoinRequestStatus {
    return this.data.status
  }

  get memberId(): string | undefined {
    return this.data.memberId
  }

  confirm(memberId: string, by: string, now = Date.now()): void {
    this.data.status = 'confirmed'
    this.data.memberId = memberId
    this.data.decidedBy = by
    this.data.decidedAt = now
  }

  reject(by?: string, now = Date.now()): void {
    this.data.status = 'rejected'
    this.data.decidedBy = by
    this.data.decidedAt = now
  }
}

@repository({ schema: 'wabot', table: 'team_join_request', constructor: TeamJoinRequest })
export class TeamJoinRequestRepository extends CrudRepository<TeamJoinRequest> {
  @query() declare findByInvitationId: (invitationId: string) => Promise<TeamJoinRequest[]>
  @query() declare findByCodeHashAndStatus: (
    codeHash: string,
    status: TeamJoinRequestStatus,
  ) => Promise<TeamJoinRequest[]>
}
