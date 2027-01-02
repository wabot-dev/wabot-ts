import { randomBytes } from 'node:crypto'
import type { Request, Response } from 'express'

import { runDetached } from '@/core/async-scope'
import { DependencyContainer, singleton } from '@/core/injection'
import { parseCookieHeader } from '@/feature/rest-controller/Cookies'
import { AnalyticsMetadataStore, IAnalyticsMetadata } from './AnalyticsMetadataStore'
import { AnalyticsWriter } from './AnalyticsWriter'
import { countryOf, deviceOf, isRobot } from './browserFacts'
import { cleanText } from './cleanText'
import { dayIn } from './days'
import { RememberLevel } from './IAnalyticsConfig'
import { Certainty, IVisitOrigin } from './origin/IVisitOrigin'
import {
  externalDomain,
  ownReferrer,
  readCampaign,
  readOrigin,
  sameCampaign,
} from './origin/readOrigin'
import { IVisitRequest, looksOf } from './requestVisit'
import { AnalyticsEvent, IAnalyticsEventData } from './stored/AnalyticsEvent'
import { AnalyticsEventRepository } from './stored/AnalyticsEventRepository'
import { IRecentVisit } from './stored/IAnalyticsEventQueries'
import { IVisitorData, visitorDataIn, visitorDataOf } from './visitorData'
import { VisitorPrints } from './VisitorPrints'

export const VISITOR_COOKIE = 'wabot_visitor'

/** A visit ends after this long without doing anything, as for everybody else who counts them. */
const IDLE_MS = 30 * 60_000
/** From the redirect to the script of the next page. */
const REDIRECT_MS = 60_000
/** A page does not wait longer to be redirected. */
const NOTE_MS = 300
const DAY_MS = 24 * 60 * 60_000
const MAX_PATH = 300
const MAX_NAME = 120
const MAX_ADDRESS = 4000
const MAX_PAGE_DATA = 20
/** Phones of the same network that look the same, to choose the one of this campaign. */
const LOOKED_AT = 10

/** What a page says when somebody arrives at it. */
export interface IPageSeen {
  url: string
  /** Only the first one since the browser loaded it. */
  referrer?: string
  /** Of a page that is not public: its route, so no id of anybody is stored. */
  path?: string
  data?: unknown
  timeZone?: unknown
}

export interface IClickSeen {
  path?: unknown
  name?: unknown
  text?: unknown
}

/** What a page keeps of its visit. */
export interface IVisitAnswer {
  visit?: string
  /** Until the tab is closed, and not only while the page is open. */
  keep: boolean
}

/** Who a request comes from, as far as it says. */
interface IIdentity {
  /** The page stopped measuring. */
  off: boolean
  visit?: string
  /** Whether the page knows its visit, or it was worked out. */
  sure: boolean
  cookie?: string
  level: RememberLevel
}

interface IKnownVisit {
  visit: AnalyticsEvent
  sure: boolean
}

/** The visits of whoever makes a request. */
interface IKnown {
  /** In this browser, the last active first. */
  here: IRecentVisit[]
  /** Whether the browser says so, or they only look alike. */
  sure: boolean
  /** The last one of the signed-in user, in any device. */
  user?: IRecentVisit
}

/** What a visit, or a lead, is traced back to. */
export interface ITrace {
  visit?: string
  origin?: IVisitOrigin
  first?: IVisitOrigin
}

/** @internal Tells visits apart, and stores what is done in them. */
@singleton()
export class Visits {
  private turns = new Map<string, Promise<unknown>>()

  constructor(
    private store: AnalyticsMetadataStore,
    private events: AnalyticsEventRepository,
    private prints: VisitorPrints,
    private writer: AnalyticsWriter,
  ) {}

  /** Somebody arrives at a page: the only thing that starts a visit. */
  async page(
    { req, res, token, looks }: IVisitRequest,
    seen: IPageSeen,
    container: DependencyContainer,
  ): Promise<IVisitAnswer> {
    const metadata = this.active()
    const url = readAddress(seen.url)
    if (!url) return { keep: false }
    const identity = this.identify(req, token)
    const at = Date.now()
    const path = cleanPath(seen.path ?? url.pathname)
    const data = await visitorDataOf(metadata, req, res, container)
    const print = await this.prints.of(looks, this.dayOf(at))

    const days = typeof identity.level === 'object' ? identity.level.days : undefined
    const cookie = identity.cookie ?? (days ? newId() : undefined)
    const visitor = cookie ?? print
    const { visit, sure, isNew } = await this.inTurn(visitor, async () => {
      const known = await this.known(identity, data.userId, print, true)
      const arrival = {
        url,
        referrer: cleanText(seen.referrer, MAX_ADDRESS),
        ignore: metadata.config.ignoreReferrers,
      }
      const brought = await this.campaignOf(arrival, path, at, print)
      const going = known.here.find(
        ({ visit, seenAt }) =>
          seenAt > at - IDLE_MS &&
          (!brought || sameCampaign(visit.origin!, brought)) &&
          // Somebody else, in a phone that looks the same.
          (!visit.userId || !data.userId || visit.userId === data.userId),
      )
      if (going) {
        const { id } = going.visit
        const sure =
          known.sure || brought?.certainty === 'exact' || known.user?.visit.id === going.visit.id
        return { visit: id, sure, isNew: false }
      }

      const origin = brought ?? readOrigin({ ...arrival, landing: path, at })
      const before = lastOf(known)
      const visit = newId()
      const started = this.eventOf('visit', at, {
        id: visit,
        visit,
        visitor,
        path,
        ...data,
        // That somebody types the address does not make the campaign that brought them less true.
        origin: origin.channel === 'direct' ? (before?.origin ?? origin) : origin,
        first: before?.first ?? origin,
        country: countryOf(seen.timeZone),
        device: deviceOf(req.get('user-agent')),
      })
      await this.events.insertMany([started])
      return { visit, sure: true, isNew: true }
    })

    const page = readPageData(seen.data)
    this.writer.add(this.eventOf('page', at, { visit, visitor, path, ...data, page }))
    // It counts from the last visit, and not from the first one.
    if (cookie && days && isNew) setCookie(req, res, cookie, days)
    return { visit: `${visit}.${sure ? 'e' : 'p'}`, keep: identity.level === 'visit' }
  }

  /** What was clicked in a page. */
  async click(
    { req, res, token, looks }: IVisitRequest,
    seen: IClickSeen,
    container: DependencyContainer,
  ): Promise<void> {
    const name = cleanText(seen.name, MAX_NAME)
    if (!name) return
    const data = await visitorDataOf(this.active(), req, res, container)
    const path = cleanPath(typeof seen.path === 'string' ? seen.path : '/')
    const text = cleanText(seen.text, MAX_NAME)
    await this.addToVisit(this.identify(req, token), looks, 'click', { name, path, text, ...data })
  }

  /** An `@action` that was called, once it is answered. */
  async action(
    { req, token, looks, container }: IVisitRequest,
    action: { name: string; path: string },
  ): Promise<void> {
    const identity = this.identify(req, token)
    if (isRobot(req.get('user-agent')) || !this.measures(identity)) return
    const data = container ? await visitorDataIn(this.active(), container) : {}
    await this.addToVisit(identity, looks, 'action', { ...action, ...data })
  }

  /**
   * A page that sends to another one loses what the ad wrote in the address. It
   * is noted down, and the visit that arrives there right after has it.
   */
  async redirected(req: Request, path: string, location: string): Promise<void> {
    if (isRobot(req.get('user-agent')) || this.active().config.autoStart === false) return
    const here = new URL(req.originalUrl, 'http://here')
    const at = Date.now()
    const origin = readCampaign(here.searchParams, cleanPath(path), at)
    const to = readAddress(location, here)
    if (!origin || !to || (to.host !== here.host && to.host !== req.get('host'))) return
    const note = runDetached(async () => {
      const visitor = await this.prints.of(looksOf(req), this.dayOf(at))
      const path = cleanPath(to.pathname)
      await this.events.insertMany([
        this.eventOf('redirect', at, {
          visit: '',
          visitor,
          path,
          origin: { ...origin, certainty: 'probable' },
        }),
      ])
    }).catch((error) => this.writer.failed(error))
    await Promise.race([note, new Promise((resolve) => setTimeout(resolve, NOTE_MS))])
  }

  /** The app changes, from a page, what its visitor is remembered by. */
  async remember(
    { req, res, token, looks }: IVisitRequest,
    level: RememberLevel,
  ): Promise<IVisitAnswer> {
    const identity = this.identify(req, token)
    const usual = this.active().config.remember ?? 'none'
    const visitor =
      typeof level === 'object'
        ? (identity.cookie ?? newId())
        : await this.prints.of(looks, this.dayOf(Date.now()))
    if (identity.visit) await this.events.moveVisit(identity.visit, visitor, !identity.sure)
    if (typeof level === 'object') setCookie(req, res, visitor, level.days)
    // A word, and not an id: if not, the next page would remember them again.
    else if (rankOf(level) < rankOf(usual)) setCookie(req, res, level, 365)
    else res.clearCookie(VISITOR_COOKIE, { path: '/' })
    return { visit: token, keep: level === 'visit' }
  }

  /** The visit that a request belongs to, for what the app records in it. */
  async trace(
    { req, token, looks }: Omit<IVisitRequest, 'res'>,
    at: number,
    userId: string | undefined,
  ): Promise<ITrace> {
    const print = await this.prints.of(looks, this.dayOf(at))
    const identity = this.identify(req, token)
    if (identity.off) return userId ? this.traceOfUser(userId) : {}
    const measured = this.measures(identity)
    const last = lastOf(await this.known(identity, userId, print, measured)) ?? {}
    // Sent before the page knew its visit: who touches the button of an ad's page
    // right away. The browser says which page it was, with what the ad wrote.
    const said = measured && !identity.visit ? this.campaignOfSender(req, at) : undefined
    if (!said) return last
    if (!last.origin || !sameCampaign(last.origin, said))
      return { origin: said, first: last.first ?? said }
    return { ...last, origin: { ...last.origin, certainty: 'exact' } }
  }

  /** The campaign in the address of the page that makes a request. */
  private campaignOfSender(req: Request, at: number): IVisitOrigin | undefined {
    const url = readAddress(`${req.protocol}://${req.get('host')}`)
    const page = url && ownReferrer({ url, referrer: cleanText(req.get('referer'), MAX_ADDRESS) })
    // Without its path, which may say whose page it is.
    return page && readCampaign(page.searchParams, undefined, at)
  }

  async traceOfUser(userId: string): Promise<ITrace> {
    const [last] = await this.events.recentVisits({ userId }, 0, 1)
    return last ? traceOf({ visit: last.visit, sure: true }) : {}
  }

  dayOf(at: number): string {
    return dayIn(this.active().config.timeZone, at)
  }

  private active(): IAnalyticsMetadata {
    const metadata = this.store.active()
    if (!metadata) throw new Error('There is no class with @analytics')
    return metadata
  }

  /** What the request itself says, without asking the database. */
  private identify(req: Request, token: string | undefined): IIdentity {
    const usual = this.active().config.remember ?? 'none'
    const cookie = readCookie(req)
    const [, visit, sure] = /^([\w-]{22})\.([ep])$/.exec(token ?? '') ?? []
    return {
      off: token === 'off',
      visit,
      sure: sure === 'e',
      cookie: cookie && cookie.length === 22 ? cookie : undefined,
      level: cookie === 'none' || cookie === 'visit' ? cookie : usual,
    }
  }

  /** Where the page decides when to start, what it does not say is not looked for. */
  private measures({ off, visit, cookie }: IIdentity): boolean {
    return !off && (this.active().config.autoStart !== false || !!visit || !!cookie)
  }

  /** The visits of whoever makes the request, by the surest thing that it says. */
  private async known(
    { visit, sure, cookie, level }: IIdentity,
    userId: string | undefined,
    print: string,
    byLooks: boolean,
  ): Promise<IKnown> {
    const user = userId ? (await this.events.recentVisits({ userId }, 0, 1))[0] : undefined
    if (visit) {
      const here = await this.events.recentVisits({ visit }, 0, 1)
      if (here.length > 0) return { here, sure, user }
    }
    if (cookie) {
      const here = await this.events.recentVisits({ visitor: cookie }, 0, LOOKED_AT)
      return { here, sure: true, user }
    }
    // Where browsers say who they are, the one that says nothing is somebody new.
    if (!byLooks || typeof level === 'object') return { here: [], sure: true, user }
    const here = await this.events.recentVisits({ visitor: print }, 0, LOOKED_AT)
    return { here, sure: false, user }
  }

  /** The campaign of the address, of the previous page or of what sent here. */
  private async campaignOf(
    arrival: { url: URL; referrer?: string; ignore?: string[] },
    path: string,
    at: number,
    print: string,
  ): Promise<IVisitOrigin | undefined> {
    const said = readCampaign(arrival.url.searchParams, path, at, externalDomain(arrival))
    if (said) return said
    const previous = ownReferrer(arrival)
    if (previous) return readCampaign(previous.searchParams, path, at)
    if (arrival.referrer === undefined) return undefined
    const note = await this.events.findRedirect(print, path, at - REDIRECT_MS)
    return note?.origin
  }

  /** Something done in a visit that already started. */
  private async addToVisit(
    identity: IIdentity,
    looks: string,
    kind: 'click' | 'action',
    data: Pick<IAnalyticsEventData, 'path' | 'name' | 'text'> & IVisitorData,
  ): Promise<void> {
    if (!this.measures(identity)) return
    const at = Date.now()
    const print = await this.prints.of(looks, this.dayOf(at))
    const visitor = identity.cookie ?? print
    let visit = identity.visit
    if (!visit) {
      const [last] = await this.events.recentVisits({ visitor }, at - IDLE_MS, 1)
      visit = last?.visit.id ?? ''
    }
    this.writer.add(this.eventOf(kind, at, { visit, visitor, ...data }))
  }

  private eventOf(
    kind: IAnalyticsEventData['kind'],
    at: number,
    data: Omit<IAnalyticsEventData, 'kind' | 'at' | 'day' | 'createdAt'>,
  ): AnalyticsEvent {
    const event = { id: newId(), createdAt: at, kind, at, day: this.dayOf(at), ...data }
    return new AnalyticsEvent(withoutUndefined(event))
  }

  /** Two pages opened at once by somebody new are one visit. */
  private async inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(key) ?? Promise.resolve()).then(task, task)
    this.turns.set(key, turn)
    try {
      return await turn
    } finally {
      if (this.turns.get(key) === turn) this.turns.delete(key)
    }
  }
}

/** What brought them before: what this browser says, or else the user, or else what looks like it. */
function lastOf({ here, sure, user }: IKnown): ITrace | undefined {
  if (here[0] && (sure || user?.visit.id === here[0].visit.id)) {
    return traceOf({ visit: here[0].visit, sure: true })
  }
  if (user) return traceOf({ visit: user.visit, sure: true })
  return here[0] && traceOf({ visit: here[0].visit, sure: false })
}

function traceOf({ visit, sure }: IKnownVisit): ITrace {
  const as = (origin: IVisitOrigin | undefined) => {
    if (!origin) return undefined
    const certainty: Certainty = sure ? origin.certainty : 'probable'
    return { ...origin, certainty }
  }
  return { visit: visit.id, origin: as(visit.origin), first: as(visit.first) }
}

function newId(): string {
  return randomBytes(16).toString('base64url')
}

function rankOf(level: RememberLevel): number {
  return typeof level === 'object' ? 2 : level === 'visit' ? 1 : 0
}

function readCookie(req: Request): string | undefined {
  try {
    return parseCookieHeader(req.headers.cookie)[VISITOR_COOKIE]
  } catch {
    return undefined
  }
}

function setCookie(req: Request, res: Response, value: string, days: number): void {
  res.cookie(VISITOR_COOKIE, value, {
    path: '/',
    maxAge: days * DAY_MS,
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
  })
}

function readAddress(address: unknown, base?: URL): URL | undefined {
  if (typeof address !== 'string' || address.length > MAX_ADDRESS) return undefined
  try {
    const url = new URL(address, base)
    return /^https?:$/.test(url.protocol) ? url : undefined
  } catch {
    return undefined
  }
}

/** `/promo/` and `/promo` are the same page. */
function cleanPath(path: string): string {
  let clean = path.split(/[?#]/)[0]!
  try {
    clean = decodeURI(clean)
  } catch {
    // As it came.
  }
  return cleanText(`/${clean.replace(/^\/+|\/+$/g, '')}`, MAX_PATH)!
}

/** What `<PageData>` said, after going through the browser. */
function readPageData(data: unknown): Record<string, unknown> | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const entries = Object.entries(data)
    .slice(0, MAX_PAGE_DATA)
    .map(([name, value]) => [
      cleanText(name, MAX_NAME),
      typeof value === 'string' ? cleanText(value, MAX_PATH) : value,
    ])
    .filter(([name, value]) => name && /^(string|number|boolean)$/.test(typeof value))
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function withoutUndefined<T extends object>(data: T): T {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) as T
}
