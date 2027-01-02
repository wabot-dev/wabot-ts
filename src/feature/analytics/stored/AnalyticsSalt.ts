import { Entity, IEntityData } from '@/core/entity'
import { CrudRepository } from '@/core/repository'
import { repository } from '@/feature/repository'

export interface IAnalyticsSaltData extends IEntityData {
  day: string
  value: string
}

/**
 * What the visitors of a day are told apart with. Once deleted, the next day,
 * nobody can work out who was who.
 */
export class AnalyticsSalt extends Entity<IAnalyticsSaltData> {
  get day() {
    return this.data.day
  }
  get value() {
    return this.data.value
  }
}

/** Its id is the day, so all the processes use the same one. */
@repository({
  schema: 'wabot',
  table: 'analytics_salt',
  constructor: AnalyticsSalt,
  id: (item: AnalyticsSalt) => item.day,
})
export class AnalyticsSaltRepository extends CrudRepository<AnalyticsSalt> {}
