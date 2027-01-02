import { Certainty, VisitChannel } from '../origin/IVisitOrigin'
import { AnalyticsDevice } from './AnalyticsEvent'

export interface IPageTotals {
  path: string
  views: number
  visits: number
  visitors: number
}

export interface IAudienceTotals {
  /** Two letters, as `CO`. */
  country?: string
  device?: AnalyticsDevice
  visits: number
  visitors: number
}

/** What tells one campaign from another. */
export interface ICampaignKey {
  channel?: VisitChannel
  source?: string
  campaign?: string
  campaignId?: string
  maybeAd?: boolean
}

export interface IOriginTotals extends ICampaignKey {
  certainty: Certainty
  visits: number
  visitors: number
}

export interface ITimesTotals {
  name: string
  /** What the button says, in public pages. */
  text?: string
  path: string
  times: number
}

/** All that happened in one day, added up. It is what is left of it after `keepDays`. */
export interface IDayTotals {
  day: string
  visits: number
  visitors: number
  views: number
  pages: IPageTotals[]
  audience: IAudienceTotals[]
  origins: IOriginTotals[]
  clicks: ITimesTotals[]
  actions: ITimesTotals[]
}

export function emptyDay(day: string): IDayTotals {
  return {
    day,
    visits: 0,
    visitors: 0,
    views: 0,
    pages: [],
    audience: [],
    origins: [],
    clicks: [],
    actions: [],
  }
}
