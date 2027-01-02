import { Entity, IEntityData } from '@/core/entity'
import { IVisitOrigin } from '../origin/IVisitOrigin'

export interface IAnalyticsConversionData extends IEntityData {
  /** One of the `events` of the analytics: `lead`, `sale`. */
  name: string
  /** Epoch ms. */
  at: number
  /** `YYYY-MM-DD` in the time zone of the analytics. */
  day: string
  /** The app's own id of what it is about: the lead, the order. */
  ref?: string
  data: Record<string, any>
  userId?: string
  own?: Record<string, any>
  visit?: string
  /** The last campaign, or site, that brought them. `undefined` if it is not known. */
  origin?: IVisitOrigin
  /** The one that brought them the first time. */
  first?: IVisitOrigin
}

/**
 * Something the app recorded, with where it came from. It is not deleted after
 * `keepDays`: the campaign of a lead matters months later.
 */
export class AnalyticsConversion extends Entity<IAnalyticsConversionData> {
  get name() {
    return this.data.name
  }
  get at() {
    return new Date(this.data.at)
  }
  get day() {
    return this.data.day
  }
  get ref() {
    return this.data.ref
  }
  get values() {
    return this.data.data
  }
  get userId() {
    return this.data.userId
  }
  get own() {
    return this.data.own
  }
  get visit() {
    return this.data.visit
  }
  get origin() {
    return this.data.origin as IVisitOrigin | undefined
  }
  get first() {
    return this.data.first as IVisitOrigin | undefined
  }
}
