import { CrudRepository } from '@/core/repository'
import { Entity, type IEntityData } from '@/core/entity'
import { query, repository } from '@/feature/repository'

export interface ITeamClientData extends IEntityData {
  /** What the client sends as `client_id`: ours (DCR) or the URL of its metadata document. */
  clientId: string
  /** `registered` with DCR, or `metadata`: a cached Client ID Metadata Document. */
  kind: 'registered' | 'metadata'
  name?: string
  uri?: string
  logoUri?: string
  redirectUris: string[]
  /** For `metadata`: until when the cached document is fresh. */
  expiresAt?: number
  registeredFrom?: string
  lastUsedAt?: number
}

/** An agent (OAuth client) that can ask the team for tokens. All are public clients. */
export class TeamClient extends Entity<ITeamClientData> {
  get clientId(): string {
    return this.data.clientId
  }

  get kind(): 'registered' | 'metadata' {
    return this.data.kind
  }

  get name(): string | undefined {
    return this.data.name
  }

  get uri(): string | undefined {
    return this.data.uri
  }

  get logoUri(): string | undefined {
    return this.data.logoUri
  }

  get redirectUris(): string[] {
    return this.data.redirectUris
  }

  isFresh(now = Date.now()): boolean {
    return this.data.kind === 'registered' || (this.data.expiresAt ?? 0) > now
  }

  refresh(data: Pick<ITeamClientData, 'name' | 'uri' | 'logoUri' | 'redirectUris' | 'expiresAt'>) {
    Object.assign(this.data, data)
  }

  touch(now = Date.now()): void {
    this.data.lastUsedAt = now
  }
}

@repository({ schema: 'wabot', table: 'team_client', constructor: TeamClient })
export class TeamClientRepository extends CrudRepository<TeamClient> {
  @query() declare findOneByClientId: (clientId: string) => Promise<TeamClient | null>
}
