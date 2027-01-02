import {
  AnalyticsEvent,
  AnalyticsEventRepository,
  emptyDay,
  IAnalyticsEventQueries,
  IDayTotals,
} from '@/feature/analytics'
import { memExtension, MemoryRepositoryExtension } from '@/feature/repository'
import { contains, groupBy } from './memory'

/** The process does not keep more: without a database this is to develop and to test. */
const MAX_EVENTS = 10_000

/** In-memory queries of {@link AnalyticsEventRepository}. Registers itself on import. */
@memExtension(AnalyticsEventRepository)
export class AnalyticsEventMemoryQueries
  extends MemoryRepositoryExtension<AnalyticsEvent>
  implements IAnalyticsEventQueries
{
  insertMany: IAnalyticsEventQueries['insertMany'] = async (events) => {
    for (const event of events) this.items.set(event.id, this.clone(event))
    for (const id of this.items.keys()) {
      if (this.items.size <= MAX_EVENTS) break
      this.items.delete(id)
    }
  }

  recentVisits: IAnalyticsEventQueries['recentVisits'] = async (who, since, limit) => {
    const [[field, value]] = Object.entries(who) as [['visitor' | 'userId' | 'visit', string]]
    const mine = this.all().filter(
      (event) => event[field] === value && event.visit && event.at.getTime() > since,
    )
    return groupBy(mine, (event) => event.visit)
      .map((events) => ({
        visit: this.items.get(events[0]!.visit)!,
        seenAt: Math.max(...events.map((event) => event.at.getTime())),
      }))
      .filter(({ visit }) => visit)
      .sort((a, b) => b.seenAt - a.seenAt)
      .slice(0, limit)
      .map(({ visit, seenAt }) => ({ visit: this.clone(visit), seenAt }))
  }

  findRedirect: IAnalyticsEventQueries['findRedirect'] = async (visitor, path, since) => {
    const found = this.all()
      .filter(
        (event) =>
          event.kind === 'redirect' &&
          event.visitor === visitor &&
          event.path === path &&
          event.at.getTime() > since,
      )
      .at(-1)
    return found ? this.clone(found) : null
  }

  moveVisit: IAnalyticsEventQueries['moveVisit'] = async (visit, visitor, probable) => {
    for (const event of this.all().filter((event) => event.visit === visit)) {
      const data = event['data']
      data.visitor = visitor
      if (probable && data.origin) data.origin.certainty = 'probable'
      if (probable && data.first) data.first.certainty = 'probable'
    }
  }

  totals: IAnalyticsEventQueries['totals'] = async ({ from, to, like }) => {
    const all = this.all().filter((event) => event.day >= from && event.day <= to)
    const done = like ? all.filter((event) => contains(event['data'], like)) : all
    const theirs = new Set(done.map((event) => event.visit))
    const visits = all.filter((event) => event.kind === 'visit' && theirs.has(event.visit))
    return groupBy([...new Set([...visits, ...done])], (event) => event.day)
      .map(([first]) => first!.day)
      .sort()
      .map((day) => {
        const ofDay = (event: AnalyticsEvent) => event.day === day
        return totalsOf(day, visits.filter(ofDay), done.filter(ofDay))
      })
      .filter(
        (totals) => totals.visits || totals.views || totals.clicks.length || totals.actions.length,
      )
  }

  daysBefore: IAnalyticsEventQueries['daysBefore'] = async (day) =>
    [...new Set(this.all().map((event) => event.day))].filter((other) => other < day).sort()

  deleteDay: IAnalyticsEventQueries['deleteDay'] = async (day) => {
    for (const event of this.all()) if (event.day === day) this.items.delete(event.id)
  }

  findOfUser: IAnalyticsEventQueries['findOfUser'] = async (userId, wholeVisits) =>
    this.ofUser(userId, wholeVisits)
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((event) => this.clone(event))

  deleteOfUser: IAnalyticsEventQueries['deleteOfUser'] = async (userId, wholeVisits) => {
    const found = this.ofUser(userId, wholeVisits)
    for (const event of found) this.items.delete(event.id)
    return found.length
  }

  private ofUser(userId: string, wholeVisits: boolean): AnalyticsEvent[] {
    const own = this.all().filter((event) => event.userId === userId)
    if (!wholeVisits) return own
    const visits = new Set(own.map((event) => event.visit).filter(Boolean))
    return this.all().filter((event) => event.userId === userId || visits.has(event.visit))
  }

  private all(): AnalyticsEvent[] {
    return [...this.items.values()]
  }
}

function totalsOf(day: string, visits: AnalyticsEvent[], done: AnalyticsEvent[]): IDayTotals {
  const count = (events: AnalyticsEvent[], field: 'visit' | 'visitor') =>
    new Set(events.map((event) => event[field])).size
  const pages = done.filter((event) => event.kind === 'page')
  const times = (kind: 'click' | 'action') =>
    groupBy(
      done.filter((event) => event.kind === kind),
      (event) => JSON.stringify([event.name, event.path]),
    ).map((events) => {
      const text = events
        .flatMap((event) => event.text ?? [])
        .sort()
        .at(-1)
      const { name, path } = events[0]!
      return { name: name!, ...(text && { text }), path, times: events.length }
    })
  return {
    ...emptyDay(day),
    visits: visits.length,
    visitors: count(visits, 'visitor'),
    views: pages.length,
    pages: groupBy(pages, (event) => event.path).map((events) => ({
      path: events[0]!.path,
      views: events.length,
      visits: count(events, 'visit'),
      visitors: count(events, 'visitor'),
    })),
    audience: groupBy(visits, (event) => `${event.country} ${event.device}`).map((events) => {
      const { country, device } = events[0]!
      return {
        ...(country && { country }),
        ...(device && { device }),
        visits: events.length,
        visitors: count(events, 'visitor'),
      }
    }),
    origins: groupBy(visits, (event) => JSON.stringify(campaignOf(event))).map((events) => ({
      ...campaignOf(events[0]!),
      visits: events.length,
      visitors: count(events, 'visitor'),
    })),
    clicks: times('click'),
    actions: times('action'),
  }
}

function campaignOf({ origin }: AnalyticsEvent) {
  const { channel, source, campaign, campaignId, maybeAd, certainty } = origin!
  return {
    channel,
    ...(source && { source }),
    ...(campaign && { campaign }),
    ...(campaignId && { campaignId }),
    ...(maybeAd && { maybeAd }),
    certainty,
  }
}
