import { Certainty, VisitChannel } from './origin/IVisitOrigin'
import { IConversionCount } from './stored/IAnalyticsConversionQueries'
import { ICampaignKey, IDayTotals, ITimesTotals } from './stored/IDayTotals'

export interface IVisitsRow {
  /** The day, the page, the country (`CO`) or the device. Empty if it is not known. */
  key: string
  visits: number
  dailyVisitors: number
  /** Pages seen. Not by country nor by device. */
  views?: number
}

export interface IVisitsReport {
  visits: number
  /**
   * The visitors of each day, added up: who comes on three days counts three
   * times, because nothing says that they are the same person.
   */
  dailyVisitors: number
  views: number
  rows: IVisitsRow[]
}

export interface ICounted {
  total: number
  /** How many of them were traced back by looks: see `Certainty`. */
  probable: number
}

/** A campaign, or a site, and what it left. */
export interface IOriginRow extends Omit<ICampaignKey, 'channel'> {
  /** `unknown`: the app recorded something and nothing says where it came from. */
  channel: VisitChannel | 'unknown'
  visits: ICounted
  dailyVisitors: number
  /** What the app recorded with `Analytics.record`, by its name. */
  conversions: Record<string, ICounted>
}

export type VisitsBy = 'day' | 'page' | 'country' | 'device'

export function visitsReport(days: IDayTotals[], by: VisitsBy, all: string[]): IVisitsReport {
  const rows = new Map<string, IVisitsRow>()
  const add = (key: string, visits: number, dailyVisitors: number, views?: number) => {
    const row = rows.get(key) ?? { key, visits: 0, dailyVisitors: 0 }
    row.visits += visits
    row.dailyVisitors += dailyVisitors
    if (views !== undefined) row.views = (row.views ?? 0) + views
    rows.set(key, row)
  }
  if (by === 'day') for (const day of all) add(day, 0, 0, 0)
  for (const day of days) {
    if (by === 'day') add(day.day, day.visits, day.visitors, day.views)
    else if (by === 'page') {
      for (const page of day.pages) add(page.path, page.visits, page.visitors, page.views)
    } else {
      for (const some of day.audience) add(some[by] ?? '', some.visits, some.visitors)
    }
  }
  const sum = (field: 'visits' | 'visitors' | 'views') =>
    days.reduce((total, day) => total + day[field], 0)
  const list = [...rows.values()]
  if (by !== 'day') {
    list.sort((a, b) => (b.views ?? b.visits) - (a.views ?? a.visits) || (a.key < b.key ? -1 : 1))
  }
  return { visits: sum('visits'), dailyVisitors: sum('visitors'), views: sum('views'), rows: list }
}

/** By site (`google`, `instagram`) or, with `campaigns`, by each campaign. */
export function originsReport(
  days: IDayTotals[],
  conversions: IConversionCount[],
  campaigns: boolean,
): IOriginRow[] {
  const rows = new Map<string, IOriginRow>()
  const rowOf = ({ channel, source, campaign, campaignId, maybeAd }: ICampaignKey) => {
    const which = { channel: channel ?? 'unknown', source, maybeAd }
    const key = { ...which, ...(campaigns && { campaign, campaignId }) } as const
    const text = JSON.stringify(key)
    let row = rows.get(text)
    if (!row) {
      row = {
        ...JSON.parse(text),
        visits: { total: 0, probable: 0 },
        dailyVisitors: 0,
        conversions: {},
      }
      rows.set(text, row!)
    }
    return row!
  }
  for (const { origins } of days) {
    for (const origin of origins) {
      const row = rowOf(origin)
      count(row.visits, origin.visits, origin.certainty)
      row.dailyVisitors += origin.visitors
    }
  }
  for (const { name, times, certainty, ...key } of conversions) {
    count((rowOf(key).conversions[name] ??= { total: 0, probable: 0 }), times, certainty)
  }
  const list = [...rows.values()].sort((a, b) => b.visits.total - a.visits.total)
  if (!campaigns) return list
  return list.filter((row) => row.campaign || row.campaignId || row.channel.startsWith('paid_'))
}

export function timesReport(days: IDayTotals[], which: 'clicks' | 'actions'): ITimesTotals[] {
  const rows = new Map<string, ITimesTotals>()
  for (const { [which]: list } of days) {
    for (const { times, ...some } of list) {
      const key = JSON.stringify([some.name, some.path])
      const row = rows.get(key) ?? { ...some, times: 0 }
      row.times += times
      rows.set(key, row)
    }
  }
  return [...rows.values()].sort((a, b) => b.times - a.times)
}

function count(counted: ICounted, times: number, certainty: Certainty | undefined): void {
  counted.total += times
  if (certainty === 'probable') counted.probable += times
}
