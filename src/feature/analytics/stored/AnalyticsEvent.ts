import { Entity, IEntityData } from '@/core/entity'
import { IVisitOrigin } from '../origin/IVisitOrigin'

/** `redirect`: a campaign that a redirect left behind, until the visit arrives at the next page. */
export type AnalyticsEventKind = 'visit' | 'page' | 'click' | 'action' | 'redirect'

export type AnalyticsDevice = 'mobile' | 'tablet' | 'desktop'

export interface IAnalyticsEventData extends IEntityData {
  kind: AnalyticsEventKind
  /** Epoch ms. */
  at: number
  /** `YYYY-MM-DD` in the time zone of the analytics. */
  day: string
  /** The id of the visit, which is the one of its `visit` event. Empty if it is not known. */
  visit: string
  /** Not a person: a browser on one day, or as long as its cookie. */
  visitor: string
  /** The page where it happened, without parameters. */
  path: string
  /** Of a click: what was clicked. Of an action: its name. */
  name?: string
  /** What the clicked button says, in public pages. */
  text?: string
  userId?: string
  /** The `visitorData` of the app. */
  own?: Record<string, any>
  /** What `<PageData>` said of the page. */
  page?: Record<string, any>
  /** Of a visit: what brought it. If it arrived directly, what brought the previous one. */
  origin?: IVisitOrigin
  /** Of a visit: what brought this visitor the first time. */
  first?: IVisitOrigin
  /** Of a visit. Approximate: it comes from the time zone of the browser. */
  country?: string
  device?: AnalyticsDevice
}

/** One thing that a visitor did. They go away after `keepDays`. */
export class AnalyticsEvent extends Entity<IAnalyticsEventData> {
  get kind() {
    return this.data.kind
  }
  get at() {
    return new Date(this.data.at)
  }
  get day() {
    return this.data.day
  }
  get visit() {
    return this.data.visit
  }
  get visitor() {
    return this.data.visitor
  }
  get path() {
    return this.data.path
  }
  get name() {
    return this.data.name
  }
  get text() {
    return this.data.text
  }
  get userId() {
    return this.data.userId
  }
  get own() {
    return this.data.own
  }
  get page() {
    return this.data.page
  }
  get origin() {
    return this.data.origin as IVisitOrigin | undefined
  }
  get first() {
    return this.data.first as IVisitOrigin | undefined
  }
  get country() {
    return this.data.country
  }
  get device() {
    return this.data.device
  }
}
