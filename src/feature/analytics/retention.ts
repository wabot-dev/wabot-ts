import { AnalyticsDay, AnalyticsDayRepository } from './stored/AnalyticsDay'
import { AnalyticsEventRepository } from './stored/AnalyticsEventRepository'
import { IDayTotals } from './stored/IDayTotals'

/** Of each list of a day, the ones with the most: anybody can make up addresses. */
const KEPT_OF_EACH = 1000

/** The days before `day` are added up, and what was done in them, one by one, is deleted. */
export async function keepOnlyTotals(
  day: string,
  events: AnalyticsEventRepository,
  days: AnalyticsDayRepository,
): Promise<void> {
  for (const old of await events.daysBefore(day)) {
    const [totals] = await events.totals({ from: old, to: old })
    if (totals && !(await days.find(old))) {
      try {
        await days.create(new AnalyticsDay({ totals: mostOf(totals) }))
      } catch (error) {
        // Another process was first.
        if (!(await days.find(old))) throw error
      }
    }
    await events.deleteDay(old)
  }
}

function mostOf(totals: IDayTotals): IDayTotals {
  const most = <T>(list: T[], by: (item: T) => number) =>
    [...list].sort((a, b) => by(b) - by(a)).slice(0, KEPT_OF_EACH)
  return {
    ...totals,
    pages: most(totals.pages, (page) => page.views),
    origins: most(totals.origins, (origin) => origin.visits),
    clicks: most(totals.clicks, (click) => click.times),
    actions: most(totals.actions, (action) => action.times),
  }
}
