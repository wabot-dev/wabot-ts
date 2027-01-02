import { AnalyticsEvent } from './AnalyticsEvent'
import { IDayTotals } from './IDayTotals'

/** What a report needs of each day; each one is a query. */
export type DayPart = Exclude<keyof IDayTotals, 'day' | 'visitors'>

export interface IAnalyticsEventFilter {
  /** `YYYY-MM-DD`, both included. */
  from: string
  to: string
  /** Only what was done with this data: the app's own and the one of the page. */
  like?: { own?: Record<string, unknown>; page?: Record<string, unknown> }
  /** Default, all of them. The others may be empty. */
  parts?: DayPart[]
}

/** A visit and when it was last active (epoch ms). */
export interface IRecentVisit {
  visit: AnalyticsEvent
  seenAt: number
}

/** The queries of {@link AnalyticsEventRepository}, written once per adapter. */
export interface IAnalyticsEventQueries {
  /** All or none. */
  insertMany(events: AnalyticsEvent[]): Promise<void>
  /** The visits with something after `since`, the last active first. */
  recentVisits(
    who: { visitor: string } | { userId: string } | { visit: string },
    since: number,
    limit: number,
  ): Promise<IRecentVisit[]>
  /** The last campaign that a redirect to this page left behind. */
  findRedirect(visitor: string, path: string, since: number): Promise<AnalyticsEvent | null>
  /** Give a visit, with all that was done in it, to another visitor id. */
  moveVisit(visit: string, visitor: string, probable: boolean): Promise<void>
  /** One for each day with something, the first day first. */
  totals(filter: IAnalyticsEventFilter): Promise<IDayTotals[]>
  /** The days before `day` which still have events. */
  daysBefore(day: string): Promise<string[]>
  deleteDay(day: string): Promise<void>
  /** In order. With `wholeVisits`, what was done in the same visits before signing in too. */
  findOfUser(userId: string, wholeVisits: boolean): Promise<AnalyticsEvent[]>
  /** How many there were. */
  deleteOfUser(userId: string, wholeVisits: boolean): Promise<number>
}
