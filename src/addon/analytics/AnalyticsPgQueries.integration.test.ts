// Needs DATABASE_URL. Each question is asked to Postgres and to the memory, with the same data.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, describe } from 'node:test'
import { Pool } from 'pg'

import { container } from '@/core/injection'
import {
  AnalyticsConversion,
  AnalyticsConversionRepository,
  AnalyticsDay,
  AnalyticsDayRepository,
  AnalyticsEvent,
  AnalyticsEventRepository,
  AnalyticsSaltRepository,
  emptyDay,
  IAnalyticsConversionQueries,
  IAnalyticsEventQueries,
  IVisitOrigin,
} from '@/feature/analytics'
import { VisitorPrints } from '@/feature/analytics/VisitorPrints'
import { PgRepositoryAdapter } from '@/feature/pg'
import { RepositoryAdapterRegistry } from '@/feature/repository'
import { AnalyticsConversionMemoryQueries, AnalyticsEventMemoryQueries } from '.'

const url = process.env.DATABASE_URL
const run = randomUUID().slice(0, 8)
const START = Date.UTC(2031, 0, 1)
const HOUR = 3_600_000

/** The same numbers in each run. */
let seed = 7
const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n
const oneOf = <T>(items: T[]) => items[upTo(items.length)]!

const origins: IVisitOrigin[] = [
  { channel: 'direct', landing: '/', certainty: 'exact' },
  { channel: 'search', source: 'google', landing: '/', certainty: 'exact' },
  {
    channel: 'paid_search',
    source: 'google',
    campaign: 'Año "nuevo"',
    campaignId: '77',
    click: { kind: 'gclid', id: 'AbC', at: START },
    landing: '/promo',
    certainty: 'probable',
  },
  { channel: 'social', source: 'instagram', maybeAd: true, landing: '/', certainty: 'exact' },
]

describe('analytics on Postgres', { skip: !url && 'DATABASE_URL is not set' }, () => {
  let pool: Pool
  let pg: AnalyticsEventRepository
  let pgConversions: AnalyticsConversionRepository
  const memory: IAnalyticsEventQueries = new AnalyticsEventMemoryQueries(new Map(), {
    table: 'x',
    constructor: AnalyticsEvent,
  })
  const kept = new Map<string, AnalyticsConversion>()
  const memoryConversions: IAnalyticsConversionQueries = new AnalyticsConversionMemoryQueries(
    kept,
    {
      table: 'x',
      constructor: AnalyticsConversion,
    },
  )
  const events: AnalyticsEvent[] = []

  before(async () => {
    pool = new Pool({ connectionString: url })
    container.registerInstance(Pool, pool)
    container.resolve(RepositoryAdapterRegistry).setDefault(new PgRepositoryAdapter(pool))
    pg = container.resolve(AnalyticsEventRepository)
    pgConversions = container.resolve(AnalyticsConversionRepository)
    await pool.query(
      'DROP TABLE IF EXISTS wabot.analytics_event, wabot.analytics_conversion, wabot.analytics_day, wabot.analytics_salt',
    )

    let id = 0
    const add = (at: number, data: any) =>
      events.push(
        new AnalyticsEvent({
          id: `${run}-${++id}`,
          createdAt: at,
          at,
          day: new Date(at).toISOString().slice(0, 10),
          ...data,
        }),
      )
    for (let v = 0; v < 120; v++) {
      const at = START + upTo(5 * 24) * HOUR
      const visit = `${run}-${id + 1}`
      const visitor = `visitor-${upTo(40)}`
      const own = oneOf([undefined, { userId: `user-${upTo(5)}`, plan: oneOf(['free', 'pro']) }])
      const who = { visit, visitor, ...(own && { own, userId: own.userId }) }
      const origin = oneOf(origins)
      const country = oneOf([undefined, 'CO', 'MX'])
      add(at, {
        kind: 'visit',
        ...who,
        path: '/',
        origin,
        first: origin,
        ...(country && { country }),
        device: oneOf(['mobile', 'desktop']),
      })
      for (let p = 0; p < 1 + upTo(4); p++) {
        const path = oneOf(['/', '/promo', '/contacto'])
        const page = oneOf([undefined, { category: 'shoes' }, { category: 'hats', sale: true }])
        add(at + p * 1000, { kind: 'page', ...who, path, ...(page && { page }) })
        if (upTo(2))
          add(at + p * 1000 + 1, { kind: 'click', ...who, path, name: 'buy', text: 'Buy' })
        if (upTo(3) === 0)
          add(at + p * 1000 + 2, { kind: 'action', ...who, path: '/', name: 'send' })
      }
    }
    await pg.insertMany(events)
    await memory.insertMany(events)
  })
  after(() => pool.end())

  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(sorted).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
    }
    if (typeof value !== 'object' || value === null) return value
    const entries = Object.entries(value).filter(([, inner]) => inner !== undefined)
    return Object.fromEntries(
      entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, inner]) => [name, sorted(inner)]),
    )
  }
  const same = async (ask: (queries: IAnalyticsEventQueries) => Promise<unknown>) => {
    const answers = [await ask(pg), await ask(memory)]
    const plain = answers.map((answer) => sorted(JSON.parse(JSON.stringify(answer ?? null))))
    assert.deepEqual(plain[0], plain[1])
    return plain[0] as any
  }

  test('the totals, whole and filtered', async () => {
    const range = { from: '2031-01-01', to: '2031-01-04' }
    const all = await same((queries) => queries.totals(range))
    assert.equal(all.length, 4)
    assert.ok(all.every((day: any) => day.visits > 0 && day.pages.length === 3))
    for (const like of [
      { own: { plan: 'pro' } },
      { page: { category: 'hats', sale: true } },
      { own: { plan: 'free' }, page: { category: 'shoes' } },
    ]) {
      const some = await same((queries) => queries.totals({ ...range, like }))
      assert.ok(some.length > 0 && some[0].visits < all[0].visits, JSON.stringify(like))
    }
    assert.deepEqual(await same((q) => q.totals({ from: '2030-01-01', to: '2030-01-02' })), [])
    for (const part of [
      'visits',
      'views',
      'pages',
      'audience',
      'origins',
      'clicks',
      'actions',
    ] as const) {
      const only = sorted((await pg.totals({ ...range, parts: [part] })).map((day) => day[part]))
      assert.deepEqual(only, sorted(all.map((day: any) => day[part])), part)
    }
  })

  test('the last visits of a visitor, of a user and of an id', async () => {
    for (let n = 0; n < 40; n++) {
      await same(async (queries) =>
        (await queries.recentVisits({ visitor: `visitor-${n}` }, START + 24 * HOUR, 3)).map(
          ({ seenAt }) => seenAt,
        ),
      )
    }
    const [found] = await pg.recentVisits({ userId: 'user-1' }, 0, 1)
    assert.equal(found!.visit.kind, 'visit')
    const [again] = await pg.recentVisits({ visit: found!.visit.id }, 0, 1)
    assert.deepEqual(again, found)
  })

  test('a redirect is found by who, where and when', async () => {
    const note = (at: number) =>
      new AnalyticsEvent({
        id: `${run}-r${at}`,
        createdAt: at,
        kind: 'redirect',
        at,
        day: '2031-01-01',
        visit: '',
        visitor: 'sent',
        path: '/es',
        origin: origins[2]! as any,
      })
    for (const queries of [pg, memory]) await queries.insertMany([note(START), note(START + 5)])
    const found = await same((queries) => queries.findRedirect('sent', '/es', START - 1))
    assert.equal(found.data.at, START + 5)
    assert.equal(await same((queries) => queries.findRedirect('sent', '/en', START - 1)), null)
    assert.equal(await same((queries) => queries.findRedirect('sent', '/es', START + 5)), null)
  })

  test('a visit moves to another visitor', async () => {
    const visit = events.find((event) => event.origin?.click)!.visit
    for (const queries of [pg, memory]) await queries.moveVisit(visit, 'moved', true)
    const found = await same((queries) => queries.recentVisits({ visitor: 'moved' }, 0, 5))
    assert.equal(found.length, 1)
    const { data } = found[0].visit
    assert.equal(data.visitor, 'moved')
    assert.equal(data.origin.certainty, 'probable')
    assert.equal(data.first.certainty, 'probable')
    assert.equal(data.origin.click.id, 'AbC')
  })

  test('what a user did, whole visits or not, and deleted', async () => {
    for (const whole of [false, true]) {
      const found = await same((queries) => queries.findOfUser('user-2', whole))
      assert.ok(found.length > 0)
    }
    assert.ok((await same((queries) => queries.deleteOfUser('user-2', false))) > 0)
    assert.deepEqual(await same((queries) => queries.findOfUser('user-2', true)), [])
  })

  test('a day is deleted', async () => {
    assert.deepEqual(await same((queries) => queries.daysBefore('2031-01-03')), [
      '2031-01-01',
      '2031-01-02',
    ])
    for (const queries of [pg, memory]) await queries.deleteDay('2031-01-01')
    assert.deepEqual(await same((queries) => queries.daysBefore('2031-01-03')), ['2031-01-02'])
  })

  test('the same events sent twice are stored once', async () => {
    const count = async () =>
      Number((await pool.query('SELECT count(*) FROM wabot.analytics_event')).rows[0].count)
    const before = await count()
    const [last] = events.slice(-1)
    await pg.insertMany([last!])
    assert.equal(await count(), before)
  })

  test('what the app recorded', async () => {
    for (let n = 0; n < 60; n++) {
      const at = START + n * HOUR
      const origin = oneOf([undefined, ...origins])
      const conversion = new AnalyticsConversion({
        name: oneOf(['lead', 'sale']),
        at,
        day: new Date(at).toISOString().slice(0, 10),
        ref: `ref-${upTo(20)}`,
        data: { value: n },
        ...(upTo(2) && { userId: `user-${upTo(3)}`, own: { plan: oneOf(['free', 'pro']) } }),
        ...(origin && { origin: origin as any, first: origins[1]! as any }),
      })
      await pgConversions.create(conversion)
      kept.set(conversion.id, conversion)
    }
    const both = async (ask: (queries: IAnalyticsConversionQueries) => Promise<unknown>) => {
      const plain = [await ask(pgConversions), await ask(memoryConversions)].map((answer) =>
        sorted(JSON.parse(JSON.stringify(answer))),
      )
      assert.deepEqual(plain[0], plain[1])
      return plain[0] as any[]
    }
    const range = { from: '2031-01-01', to: '2031-01-02' }
    assert.equal((await both((q) => q.search(range, { limit: 100 }))).length, 48)
    const pro = { ...range, name: 'sale', own: { plan: 'pro' } }
    assert.ok((await both((q) => q.search(pro, { limit: 100 }))).length > 0)
    await both((q) => q.search(range, { limit: 5, before: START + 20 * HOUR }))
    assert.ok((await both((q) => q.countByCampaign(range))).length > 5)
    await both((q) => q.countByCampaign(pro))
    assert.ok((await both((q) => q.findOf({ ref: 'ref-3' }))).length > 0)
    assert.ok((await both((q) => q.findOf({ userId: 'user-1' }))).length > 0)
  })

  test('the totals of a day, and the secret of a day, are stored once', async () => {
    const days = container.resolve(AnalyticsDayRepository)
    await days.create(new AnalyticsDay({ totals: emptyDay('2031-01-01') as any }))
    await assert.rejects(days.create(new AnalyticsDay({ totals: emptyDay('2031-01-01') as any })))
    assert.equal((await days.findByIds(['2031-01-01', '2031-01-02'])).length, 1)

    // Two processes, in the first visit of the day.
    const salts = container.resolve(AnalyticsSaltRepository)
    const prints = await Promise.all(
      [1, 2, 3].map(() => new VisitorPrints(salts).of('1.2.3.4\nSafari', '2031-01-01')),
    )
    assert.equal(new Set(prints).size, 1)
    assert.notEqual(await new VisitorPrints(salts).of('1.2.3.4\nSafari', '2031-01-02'), prints[0])
    const left = (await salts.findAll()).map(({ day }) => day)
    assert.ok(left.includes('2031-01-02') && !left.includes('2031-01-01'), left.join())
  })
})
