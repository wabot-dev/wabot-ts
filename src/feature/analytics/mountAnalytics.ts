import { Express, NextFunction, Request, Response, text } from 'express'

import { container, DependencyContainer } from '@/core/injection'
import { Logger } from '@/core/logger'
import { isSameOriginRequest } from '@/feature/ui-controller/SensitivePageGuard'
import type { IUiAnalytics } from '@/feature/ui-controller/IUiAnalytics'
import { AnalyticsDayRepository } from './stored/AnalyticsDay'
import { AnalyticsEventRepository } from './stored/AnalyticsEventRepository'
import { AnalyticsMetadataStore, readLevel } from './AnalyticsMetadataStore'
import { AnalyticsWriter } from './AnalyticsWriter'
import { countryOf, isRobot } from './browserFacts'
import { VISIT_ROUTE, VISIT_SCRIPT, VISIT_SCRIPT_URL } from './browser/visitScript'
import { addDays } from './days'
import { currentVisitRequest, runWithVisitRequest } from './requestVisit'
import { keepOnlyTotals } from './retention'
import { IVisitAnswer, Visits } from './Visits'

/** Whole offices, and phones of the same company, share an address. */
const EACH_MINUTE = 600
const MAX_BODY = '16kb'
const KEEP_DAYS = 90
const CLEAN_EVERY_MS = 60 * 60_000

const logger = new Logger('wabot:analytics')

/**
 * Takes what the pages measure, if a class of the app has `@analytics`. Before
 * the routes of the app, so what runs in them can tell whose visit it is.
 * `run()` calls it.
 */
export function mountAnalytics(
  app: Express,
  baseContainer: DependencyContainer = container,
): IUiAnalytics | undefined {
  const metadata = baseContainer.resolve(AnalyticsMetadataStore).active()
  if (!metadata) return undefined
  const { config } = metadata
  const visits = baseContainer.resolve(Visits)
  const writer = baseContainer.resolve(AnalyticsWriter)
  const allowed = limiter(EACH_MINUTE)
  // Slow once: not while the first visitor waits.
  countryOf('UTC')

  app.use((req: Request, res: Response, next: NextFunction) => runWithVisitRequest(req, res, next))

  app.get(`${VISIT_ROUTE}.js`, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.type('text/javascript').send(VISIT_SCRIPT)
  })

  app.post(
    VISIT_ROUTE,
    (req: Request, res: Response, next: NextFunction) => {
      warnAboutProxy(req)
      res.setHeader('Cache-Control', 'no-store')
      if (!isSameOriginRequest(req)) res.status(403).end()
      else if (isRobot(req.get('user-agent'))) res.status(204).end()
      else if (!allowed(req.ip ?? '')) res.status(429).end()
      else next()
    },
    text({ type: () => true, limit: MAX_BODY }),
    async (req: Request, res: Response) => {
      try {
        const answer = await take(req, res)
        if (!res.headersSent) answer ? res.json(answer) : res.status(204).end()
      } catch (error) {
        writer.failed(error)
        if (!res.headersSent) res.status(204).end()
      }
    },
    // Too long, or cut: whoever wrote it is not the script.
    (_error: unknown, _req: Request, res: Response, next: NextFunction) => {
      if (res.headersSent) next()
      else res.status(400).end()
    },
  )

  async function take(req: Request, res: Response): Promise<IVisitAnswer | undefined> {
    const body = readBody(req.body)
    const request = { ...currentVisitRequest()!, req, res, token: asText(body.visit) }
    if (isObject(body.page)) {
      const { url, referrer, path, data, timeZone } = body.page
      const seen = {
        url: String(url),
        referrer: asText(referrer),
        path: asText(path),
        data,
        timeZone,
      }
      const answer = await visits.page(request, seen, baseContainer)
      clean()
      return answer
    }
    if (isObject(body.click)) await visits.click(request, body.click, baseContainer)
    const level = readLevel(body.remember)
    return level && visits.remember(request, level)
  }

  let cleanedAt = 0
  function clean(): void {
    if (Date.now() - cleanedAt < CLEAN_EVERY_MS) return
    cleanedAt = Date.now()
    const first = addDays(visits.dayOf(Date.now()), -(config.keepDays ?? KEEP_DAYS))
    const events = baseContainer.resolve(AnalyticsEventRepository)
    const days = baseContainer.resolve(AnalyticsDayRepository)
    writer.do(() => keepOnlyTotals(first, events, days))
  }

  return {
    script: VISIT_SCRIPT_URL,
    auto: config.autoStart !== false,
    redirected: (req, path, location) => visits.redirected(req, path, location),
    async action(name, path) {
      const request = currentVisitRequest()
      if (!request) return
      await visits.action(request, { name, path }).catch((error) => writer.failed(error))
    },
  }
}

/** In the memory of the process: one more trip to the database would cost more than the event. */
function limiter(eachMinute: number): (key: string) => boolean {
  let counted = new Map<string, number>()
  let since = Date.now()
  return (key) => {
    if (Date.now() - since > 60_000) {
      counted = new Map()
      since = Date.now()
    }
    const times = (counted.get(key) ?? 0) + 1
    counted.set(key, times)
    return times <= eachMinute
  }
}

let warned = false
function warnAboutProxy(req: Request): void {
  if (warned || !req.headers['x-forwarded-for'] || req.app.get('trust proxy')) return
  warned = true
  logger.warn(
    'The requests come through a proxy, and WABOT_TRUST_PROXY is not set: all the visitors look ' +
      'like one, because they have the address of the proxy. Set it to how many there are (1).',
  )
}

function readBody(body: unknown): Record<string, unknown> {
  const read: unknown = typeof body === 'string' && body ? JSON.parse(body) : {}
  return isObject(read) ? read : {}
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}
