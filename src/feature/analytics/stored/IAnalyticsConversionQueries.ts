import { Certainty } from '../origin/IVisitOrigin'
import { AnalyticsConversion } from './AnalyticsConversion'
import { ICampaignKey } from './IDayTotals'

export interface IAnalyticsConversionFilter {
  /** `YYYY-MM-DD`, both included. */
  from: string
  to: string
  name?: string
  /** Only the ones of visitors with this data of the app. */
  own?: Record<string, unknown>
}

export interface IConversionCount extends ICampaignKey {
  name: string
  certainty?: Certainty
  times: number
}

/** The queries of {@link AnalyticsConversionRepository}, written once per adapter. */
export interface IAnalyticsConversionQueries {
  /** The newest first. */
  search(
    filter: IAnalyticsConversionFilter,
    page: { limit: number; before?: number },
  ): Promise<AnalyticsConversion[]>
  /** How many of each name there are for each campaign. */
  countByCampaign(filter: IAnalyticsConversionFilter): Promise<IConversionCount[]>
  /** In order. */
  findOf(who: { ref: string } | { userId: string }): Promise<AnalyticsConversion[]>
}
