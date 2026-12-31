import { CrudRepository } from '@/core/repository'
import { query, queryExtension, repository } from '@/feature/repository'
import { Behavior } from './Behavior'
import { BehaviorTest } from './BehaviorTest'
import { BehaviorVersion } from './BehaviorVersion'
import { IBehaviorQueries } from './IBehaviorQueries'

/** The behaviors that users made. Read them here; to make or change one use `Behaviors`. */
@repository({ schema: 'wabot', table: 'behavior', constructor: Behavior })
export class BehaviorRepository extends CrudRepository<Behavior, IBehaviorQueries> {
  @queryExtension() declare findByMetadata: IBehaviorQueries['findByMetadata']
}

/** Every version of them. */
@repository({ schema: 'wabot', table: 'behavior_version', constructor: BehaviorVersion })
export class BehaviorVersionRepository extends CrudRepository<BehaviorVersion> {
  @query() declare findOneByBehaviorIdAndVersion: (
    behaviorId: string,
    version: number,
  ) => Promise<BehaviorVersion | null>

  @query() declare findByBehaviorId: (behaviorId: string) => Promise<BehaviorVersion[]>

  @query() declare deleteByBehaviorId: (behaviorId: string) => Promise<void>
}

/** Every attempt to pass the tests, with its conversations. */
@repository({ schema: 'wabot', table: 'behavior_test', constructor: BehaviorTest })
export class BehaviorTestRepository extends CrudRepository<BehaviorTest> {
  @query() declare findByBehaviorIdAndVersionOrderByCreatedAtDesc: (
    behaviorId: string,
    version: number,
  ) => Promise<BehaviorTest[]>

  @query() declare findOneByBehaviorIdAndVersionOrderByCreatedAtDesc: (
    behaviorId: string,
    version: number,
  ) => Promise<BehaviorTest | null>

  @query() declare findByBehaviorIdAndStatus: (
    behaviorId: string,
    status: string,
  ) => Promise<BehaviorTest[]>

  @query() declare deleteByBehaviorId: (behaviorId: string) => Promise<void>
}
