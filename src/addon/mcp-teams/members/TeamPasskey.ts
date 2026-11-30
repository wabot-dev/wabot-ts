import { CrudRepository } from '@/core/repository'
import { Entity, type IEntityData } from '@/core/entity'
import { query, repository } from '@/feature/repository'

/** A WebAuthn credential as the passkey ceremonies store it (all binary as base64url). */
export interface ITeamPasskeyCredential {
  credentialId: string
  publicKey: string
  counter: number
  transports?: string[]
  /** `singleDevice` or `multiDevice` (synced). */
  deviceType?: string
  backedUp?: boolean
  aaguid?: string
}

export interface ITeamPasskeyData extends IEntityData, ITeamPasskeyCredential {
  memberId: string
  /** Where it was registered, for people: "Chrome on macOS". */
  device?: string
  lastUsedAt?: number
}

/** A member's passkey: the public key that verifies their sign-ins. */
export class TeamPasskey extends Entity<ITeamPasskeyData> {
  get memberId(): string {
    return this.data.memberId
  }

  get credentialId(): string {
    return this.data.credentialId
  }

  get publicKey(): string {
    return this.data.publicKey
  }

  get counter(): number {
    return this.data.counter
  }

  get transports(): string[] | undefined {
    return this.data.transports
  }

  get device(): string | undefined {
    return this.data.device
  }

  used(counter: number, now = Date.now()): void {
    this.data.counter = counter
    this.data.lastUsedAt = now
  }
}

@repository({ schema: 'wabot', table: 'team_passkey', constructor: TeamPasskey })
export class TeamPasskeyRepository extends CrudRepository<TeamPasskey> {
  @query() declare findOneByCredentialId: (credentialId: string) => Promise<TeamPasskey | null>
  @query() declare findByMemberId: (memberId: string) => Promise<TeamPasskey[]>
}
