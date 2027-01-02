import { CrudRepository } from '@/core/repository'
import { queryExtension, repository } from '@/feature/repository'
import { AnalyticsEvent } from './AnalyticsEvent'
import { IAnalyticsEventQueries } from './IAnalyticsEventQueries'

/** What visitors do, one by one, for `keepDays`. To ask about it use `Analytics`. */
@repository({
  schema: 'wabot',
  table: 'analytics_event',
  constructor: AnalyticsEvent,
  add: {
    columns: {
      kind: { type: 'TEXT', value: (event) => event.kind },
      day: { type: 'TEXT', value: (event) => event.day },
      at: { type: 'BIGINT', value: (event) => event.at.getTime() },
      visit: { type: 'TEXT', value: (event) => event.visit },
      visitor: { type: 'TEXT', value: (event) => event.visitor },
    },
  },
  indexes: [
    { fields: ['day', 'kind'], kind: 'range' },
    { fields: ['visitor', 'at'], kind: 'range' },
    { fields: ['visit', 'at'], kind: 'range' },
    { fields: ['userId', 'at'], kind: 'range' },
  ],
})
export class AnalyticsEventRepository extends CrudRepository<
  AnalyticsEvent,
  IAnalyticsEventQueries
> {
  @queryExtension() declare insertMany: IAnalyticsEventQueries['insertMany']
  @queryExtension() declare recentVisits: IAnalyticsEventQueries['recentVisits']
  @queryExtension() declare findRedirect: IAnalyticsEventQueries['findRedirect']
  @queryExtension() declare moveVisit: IAnalyticsEventQueries['moveVisit']
  @queryExtension() declare totals: IAnalyticsEventQueries['totals']
  @queryExtension() declare daysBefore: IAnalyticsEventQueries['daysBefore']
  @queryExtension() declare deleteDay: IAnalyticsEventQueries['deleteDay']
  @queryExtension() declare findOfUser: IAnalyticsEventQueries['findOfUser']
  @queryExtension() declare deleteOfUser: IAnalyticsEventQueries['deleteOfUser']
}
