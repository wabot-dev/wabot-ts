import { Entity, IEntityData } from '@/core/entity'
import { CrudRepository } from '@/core/repository'
import { repository } from '@/feature/repository'
import { IDayTotals } from './IDayTotals'

export interface IAnalyticsDayData extends IEntityData {
  totals: IDayTotals
}

/** The totals of a day whose events were already deleted. */
export class AnalyticsDay extends Entity<IAnalyticsDayData> {
  get totals() {
    return this.data.totals as IDayTotals
  }
}

/** Its id is the day, so two processes cannot store it twice. */
@repository({
  schema: 'wabot',
  table: 'analytics_day',
  constructor: AnalyticsDay,
  id: (item: AnalyticsDay) => item.totals.day,
})
export class AnalyticsDayRepository extends CrudRepository<AnalyticsDay> {}
