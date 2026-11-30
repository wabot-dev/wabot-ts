import { CrudRepository } from '@/core/repository'
import { query, repository } from '@/feature/repository'
import { TeamMember, type TeamRole } from './TeamMember'

/** The team's members: in memory without a database, Postgres with `DATABASE_URL`. */
@repository({
  schema: 'wabot',
  table: 'team_member',
  constructor: TeamMember,
  audit: { stream: 'team' },
})
export class TeamMemberRepository extends CrudRepository<TeamMember> {
  /** `email` must be normalized (`TeamMember.normalizeEmail`). */
  @query() declare findOneByEmail: (email: string) => Promise<TeamMember | null>
  @query() declare findByTeamRole: (teamRole: TeamRole) => Promise<TeamMember[]>
  @query() declare findByStatus: (status: 'active' | 'removed') => Promise<TeamMember[]>
}
