import type { IConstructor } from '@/core/generics'
import type { IMiddleware } from '@/feature/rest-controller'

/**
 * What the browser of a visitor keeps, to know where a lead came from some
 * pages, or some days, later:
 *
 * - `'none'`: nothing.
 * - `'visit'`: a random id in `sessionStorage`, until the tab is closed.
 * - `{ days }`: a cookie of this site with a random id, which scripts cannot read.
 */
export type RememberLevel = 'none' | 'visit' | { days: number }

export interface IAnalyticsConfig {
  /**
   * The app's own data of each visitor (the user, the plan), stored with what
   * they do: a class with validators. What it does not declare is not stored.
   * `userId` is the one the visitor is recognized by. The values come from the
   * `visitorData()` of the class.
   */
  visitorData?: IConstructor<any>
  /** What the app records with `Analytics.record`, by name: a class with validators each. */
  events?: Record<string, IConstructor<any>>
  /**
   * Run before `visitorData()`, as the middlewares of a view: the ones that read
   * the session. If one rejects, what happened is stored without the data.
   */
  middlewares?: IConstructor<IMiddleware>[]
  /** Default `'none'`. A page can change it for its visitor with `rememberVisitor`. */
  remember?: RememberLevel
  /**
   * `false`: nothing is measured in a page until it calls `startVisits()`.
   * Default `true`.
   */
  autoStart?: boolean
  /** How long each visit, click and action is kept. Then only the totals of the day are. Default 90. */
  keepDays?: number
  /** Where a day starts, e.g. `America/Bogota`. Default `UTC`. */
  timeZone?: string
  /**
   * Domains that are never the origin of a visit: a payment gateway which takes
   * more than half an hour, another domain of the same business.
   */
  ignoreReferrers?: string[]
  /**
   * In the history of a user (`journey`, `exportUser`, `deleteUser`), count what
   * was done in the same visit before signing in too. Default `false`.
   */
  linkBeforeLogin?: boolean
}

/** What a class with `@analytics` may have. */
export interface IAnalytics<D extends object = Record<string, never>> {
  /** The app's own data of who makes the request: `{}` if nobody signed in. */
  visitorData?(): D | Promise<D>
}
