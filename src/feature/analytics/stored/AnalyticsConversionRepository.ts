import { CrudRepository } from '@/core/repository'
import { queryExtension, repository } from '@/feature/repository'
import { AnalyticsConversion } from './AnalyticsConversion'
import { IAnalyticsConversionQueries } from './IAnalyticsConversionQueries'

/** What the app recorded (leads, sales), with its campaign. To ask about it use `Analytics`. */
@repository({
  schema: 'wabot',
  table: 'analytics_conversion',
  constructor: AnalyticsConversion,
  indexes: [{ fields: ['day'], kind: 'range' }, { fields: ['ref'] }, { fields: ['userId'] }],
})
export class AnalyticsConversionRepository extends CrudRepository<
  AnalyticsConversion,
  IAnalyticsConversionQueries
> {
  @queryExtension() declare search: IAnalyticsConversionQueries['search']
  @queryExtension() declare countByCampaign: IAnalyticsConversionQueries['countByCampaign']
  @queryExtension() declare findOf: IAnalyticsConversionQueries['findOf']
}
