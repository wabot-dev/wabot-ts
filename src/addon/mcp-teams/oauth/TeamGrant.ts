import { CrudRepository } from '@/core/repository'
import { Entity, type IEntityData } from '@/core/entity'
import { query, repository } from '@/feature/repository'

export interface ITeamGrantData extends IEntityData {
  memberId: string
  clientId: string
  server: string
  scopes: string[]
}

/** A consent given once: that member, that client, that server. Not asked again. */
export class TeamGrant extends Entity<ITeamGrantData> {
  get memberId(): string {
    return this.data.memberId
  }

  get clientId(): string {
    return this.data.clientId
  }

  get server(): string {
    return this.data.server
  }

  get scopes(): string[] {
    return this.data.scopes
  }

  covers(scopes: readonly string[]): boolean {
    return scopes.every((scope) => this.data.scopes.includes(scope))
  }

  widen(scopes: readonly string[]): void {
    this.data.scopes = [...new Set([...this.data.scopes, ...scopes])]
  }
}

@repository({ schema: 'wabot', table: 'team_grant', constructor: TeamGrant })
export class TeamGrantRepository extends CrudRepository<TeamGrant> {
  @query() declare findOneByMemberIdAndClientIdAndServer: (
    memberId: string,
    clientId: string,
    server: string,
  ) => Promise<TeamGrant | null>
  @query() declare findByMemberId: (memberId: string) => Promise<TeamGrant[]>
}
