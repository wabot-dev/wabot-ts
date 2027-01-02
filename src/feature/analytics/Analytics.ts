import { CustomError } from '@/core/error'
import { injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { validateAndTransform } from '@/core/validation'
import { AnalyticsMetadataStore } from './AnalyticsMetadataStore'
import { AnalyticsWriter } from './AnalyticsWriter'
import { cleanData } from './cleanText'
import { conversionsCsv } from './conversionsCsv'
import { addDays, daysBetween, isDay } from './days'
import { IVisitOrigin } from './origin/IVisitOrigin'
import {
  IOriginRow,
  IVisitsReport,
  originsReport,
  timesReport,
  VisitsBy,
  visitsReport,
} from './reports'
import { currentVisitRequest } from './requestVisit'
import { AnalyticsConversion } from './stored/AnalyticsConversion'
import { AnalyticsConversionRepository } from './stored/AnalyticsConversionRepository'
import { AnalyticsDayRepository } from './stored/AnalyticsDay'
import { AnalyticsEventRepository } from './stored/AnalyticsEventRepository'
import { DayPart } from './stored/IAnalyticsEventQueries'
import { IDayTotals, ITimesTotals } from './stored/IDayTotals'
import { visitorDataIn } from './visitorData'
import { ITrace, Visits } from './Visits'

const logger = new Logger('wabot:analytics')
const DEFAULT_DAYS = 30
const DEFAULT_LIMIT = 100
const MAX_RANGE_DAYS = 3700
const MAX_REF = 200

export interface IAnalyticsPeriod {
  /** `YYYY-MM-DD` in the time zone of the analytics, included. Default, 30 days with `to`. */
  from?: string
  /** Included. Default, today. */
  to?: string
}

export interface IAnalyticsQuestion extends IAnalyticsPeriod {
  /** Only who has this data of the app: `{ plan: 'pro' }`. Only for the last `keepDays`. */
  where?: Record<string, unknown>
}

export interface IVisitsQuestion extends IAnalyticsQuestion {
  /** Default `'day'`. */
  by?: VisitsBy
  /** Only the pages with this `<PageData>`: `{ category: 'shoes' }`. Only for the last `keepDays`. */
  page?: Record<string, unknown>
}

export interface IConversionsQuestion extends IAnalyticsQuestion {
  /** One of the `events`. Default, all. */
  name?: string
  /** Default 100. */
  limit?: number
  /** The ones before this moment: the `at` of the last one you have. */
  before?: Date
}

export interface IRecordOptions {
  /**
   * The app's own id of what it is about (the lead, the order). What is recorded
   * later with the same one has the same campaign.
   */
  ref?: string
  /** Whose it is, where nobody makes a request: a webhook, a cron. */
  userId?: string
}

/** One step of what a user did. */
export interface IJourneyStep {
  at: Date
  /** Or the name of what the app recorded: `lead`. */
  kind: string
  path?: string
  /** What was clicked, or the action that was called. */
  name?: string
  ref?: string
  data?: Record<string, unknown>
  /** Of a visit, and of what the app recorded. */
  origin?: IVisitOrigin
}

/**
 * The visits of the app: what it records in them (a lead, a sale) and the
 * answers to what it asks. `E` are its `events`: `Analytics<{ lead: LeadEvent }>`.
 *
 * It knows nothing about permissions: whoever shows an answer checks who asks.
 */
@injectable()
export class Analytics<E extends object = Record<string, any>> {
  constructor(
    private store: AnalyticsMetadataStore,
    private visitsOf: Visits,
    private writer: AnalyticsWriter,
    private events: AnalyticsEventRepository,
    private stored: AnalyticsConversionRepository,
    private days: AnalyticsDayRepository,
  ) {}

  /**
   * Something that matters to the app happened: a lead, a sale. It is stored
   * with the campaign that brought whoever makes this request, or with the one
   * of what was recorded before with the same `ref`.
   *
   * It does not wait for the database nor throw: what is wrong stays in the log.
   */
  async record<N extends keyof E & string>(
    name: N,
    data: E[N],
    options: IRecordOptions = {},
  ): Promise<void> {
    const metadata = this.store.active()
    if (!metadata) {
      logger.error(`'${name}' was not recorded: no class of the app has @analytics`)
      return
    }
    const model = metadata.config.events?.[name]
    if (!model) {
      logger.error(`'${name}' was not recorded: it is not one of the events of @analytics`)
      return
    }
    const { value, error } = validateAndTransform(data as any, model)
    const values = error ? undefined : cleanData({ ...(value as Record<string, unknown>) })
    if (!values) {
      const wrong = Object.keys(error?.properties ?? {}).join(', ')
      logger.error(`'${name}' was not recorded: its data is not valid (${wrong})`)
      return
    }

    const at = Date.now()
    const request = currentVisitRequest()
    // Now, and not later: when the request ends, its container does too.
    const visitor = request?.container ? await visitorDataIn(metadata, request.container) : {}
    const userId = options.userId ?? visitor.userId
    const ref = options.ref === undefined ? undefined : cleanRef(options.ref)
    const asked = request && { ...request }
    const day = this.visitsOf.dayOf(at)

    this.writer.do(async () => {
      let trace: ITrace = {}
      const before = ref && (await this.stored.findOf({ ref })).filter((item) => item.origin).at(-1)
      if (before) trace = { visit: before.visit, origin: before.origin, first: before.first }
      else if (asked) trace = await this.visitsOf.trace(asked, at, userId)
      else if (userId) trace = await this.visitsOf.traceOfUser(userId)
      const { own } = visitor
      const all = { name, at, day, ref, data: values, userId, own, ...trace }
      const present = Object.entries(all).filter(([, some]) => some !== undefined)
      await this.stored.create(new AnalyticsConversion(Object.fromEntries(present) as typeof all))
    })
  }

  /** How many visits and visitors, by day, page, country or device. */
  async visits(asked: IVisitsQuestion = {}): Promise<IVisitsReport> {
    const { from, to } = this.period(asked)
    const by = asked.by ?? 'day'
    const parts: DayPart[] = ['visits', 'views']
    if (by !== 'day') parts.push(by === 'page' ? 'pages' : 'audience')
    const days = await this.totals(from, to, parts, { own: asked.where, page: asked.page })
    return visitsReport(days, by, daysBetween(from, to))
  }

  /** Which sites they come from, and what each left: leads, sales. */
  origins(asked: IAnalyticsQuestion = {}): Promise<IOriginRow[]> {
    return this.byOrigin(asked, false)
  }

  /** The same for each campaign. */
  campaigns(asked: IAnalyticsQuestion = {}): Promise<IOriginRow[]> {
    return this.byOrigin(asked, true)
  }

  /** What is clicked, the most first. */
  async clicks(asked: IAnalyticsQuestion = {}): Promise<ITimesTotals[]> {
    const { from, to } = this.period(asked)
    return timesReport(await this.totals(from, to, ['clicks'], { own: asked.where }), 'clicks')
  }

  /** Which `@action` are called, the most first. */
  async actions(asked: IAnalyticsQuestion = {}): Promise<ITimesTotals[]> {
    const { from, to } = this.period(asked)
    return timesReport(await this.totals(from, to, ['actions'], { own: asked.where }), 'actions')
  }

  /** What the app recorded, the newest first. */
  async conversions(asked: IConversionsQuestion = {}): Promise<AnalyticsConversion[]> {
    const filter = { ...this.period(asked), name: asked.name, own: asked.where }
    await this.writer.flush()
    const page = { limit: asked.limit ?? DEFAULT_LIMIT, before: asked.before?.getTime() }
    return this.stored.search(filter, page)
  }

  /**
   * The same as a CSV file, with the click of each ad and when it was. Nothing
   * in it runs as a formula when a spreadsheet opens it.
   */
  async conversionsCsv(asked: IConversionsQuestion = {}): Promise<string> {
    return conversionsCsv(await this.conversions({ limit: 10_000, ...asked }))
  }

  /** What brought the lead with this `ref`; `undefined` if it is not known. */
  async originOf(ref: string): Promise<IVisitOrigin | undefined> {
    await this.writer.flush()
    const same = await this.stored.findOf({ ref: cleanRef(ref) })
    return same.filter((item) => item.origin).at(-1)?.origin
  }

  /** What a user did, in order. */
  async journey(userId: string): Promise<IJourneyStep[]> {
    const { events, conversions } = await this.ofUser(userId)
    const steps: IJourneyStep[] = [
      ...events.map(({ at, kind, path, name, page: data, origin }) => ({
        at,
        kind,
        path,
        name,
        data,
        origin,
      })),
      ...conversions.map(({ at, name: kind, ref, values: data, origin }) => ({
        at,
        kind,
        ref,
        data,
        origin,
      })),
    ]
    return steps.sort((a, b) => a.at.getTime() - b.at.getTime())
  }

  /** All that is stored about a user, as JSON. */
  async exportUser(userId: string): Promise<{ events: object[]; conversions: object[] }> {
    const { events, conversions } = await this.ofUser(userId)
    const plain = (item: { data: object } | any): object => JSON.parse(JSON.stringify(item['data']))
    return { events: events.map(plain), conversions: conversions.map(plain) }
  }

  /** Deletes it. The totals of the days that were already added up do not say whose they are. */
  async deleteUser(userId: string): Promise<void> {
    const { conversions } = await this.ofUser(userId)
    await this.events.deleteOfUser(userId, this.wholeVisits())
    for (const conversion of conversions) await this.stored.delete(conversion)
  }

  /** Deletes what was recorded with a `ref`: a lead that asks to be forgotten. */
  async deleteRef(ref: string): Promise<void> {
    await this.writer.flush()
    for (const conversion of await this.stored.findOf({ ref: cleanRef(ref) })) {
      await this.stored.delete(conversion)
    }
  }

  private async ofUser(userId: string) {
    await this.writer.flush()
    return {
      events: await this.events.findOfUser(userId, this.wholeVisits()),
      conversions: await this.stored.findOf({ userId }),
    }
  }

  private wholeVisits(): boolean {
    return this.store.active()?.config.linkBeforeLogin === true
  }

  private async byOrigin(asked: IAnalyticsQuestion, campaigns: boolean): Promise<IOriginRow[]> {
    const { from, to } = this.period(asked)
    const days = await this.totals(from, to, ['origins'], { own: asked.where })
    const conversions = await this.stored.countByCampaign({ from, to, own: asked.where })
    return originsReport(days, conversions, campaigns)
  }

  /** Of each day: from what was done in it or, once deleted, from its totals. */
  private async totals(
    from: string,
    to: string,
    parts: DayPart[],
    asked: { own?: Record<string, unknown>; page?: Record<string, unknown> },
  ): Promise<IDayTotals[]> {
    await this.writer.flush()
    const like = cleanData(asked)
    const filtered = !!like && Object.keys(like).length > 0
    const found = await this.events.totals({ from, to, parts, ...(filtered && { like }) })
    if (filtered) return found
    const kept = await this.days.findByIds(daysBetween(from, to))
    const old = new Map(kept.map(({ totals }) => [totals.day, totals]))
    return [...old.values(), ...found.filter(({ day }) => !old.has(day))]
  }

  private period({ from, to }: IAnalyticsPeriod): { from: string; to: string } {
    const last = to ?? this.visitsOf.dayOf(Date.now())
    const first = from ?? (isDay(last) ? addDays(last, 1 - DEFAULT_DAYS) : last)
    if (!isDay(first) || !isDay(last)) throw badPeriod('the days are written as 2027-01-31')
    if (first > last) throw badPeriod('`from` is after `to`')
    if (addDays(first, MAX_RANGE_DAYS) < last) throw badPeriod('it is more than ten years')
    return { from: first, to: last }
  }
}

function badPeriod(problem: string): CustomError {
  return new CustomError({ httpCode: 400, code: 'ANALYTICS_PERIOD', message: problem })
}

function cleanRef(ref: string): string {
  return String(ref).slice(0, MAX_REF)
}
