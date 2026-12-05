import { CrudRepository } from '@/core/repository'
import { query, repository } from '@/feature/repository'
import { TeamMemberRole } from './TeamMemberRole'

/** Each member's role per server. */
@repository({
  schema: 'wabot',
  table: 'team_member_role',
  constructor: TeamMemberRole,
  audit: { stream: 'team' },
})
export class TeamMemberRoleRepository extends CrudRepository<TeamMemberRole> {
  @query() declare findOneByMemberIdAndServer: (
    memberId: string,
    server: string,
  ) => Promise<TeamMemberRole | null>
  @query() declare findByMemberId: (memberId: string) => Promise<TeamMemberRole[]>
  @query() declare findByServer: (server: string) => Promise<TeamMemberRole[]>
}
