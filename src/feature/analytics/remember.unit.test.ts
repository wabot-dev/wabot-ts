import '@/addon/analytics'

import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { h } from 'preact'

import { IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import { isString } from '@/core/validation'
import { action, uiController, view } from '@/feature/ui-controller'
import { createUiHarness, IUiVisit, UiHarness, useMemoryRepositories } from '@/testing'
import { Analytics, analytics, AnalyticsDayRepository, AnalyticsEventRepository } from '.'
import { AnalyticsMetadataStore } from './AnalyticsMetadataStore'
import { addDays } from './days'
import { keepOnlyTotals } from './retention'

useMemoryRepositories()

class LeadEvent {
  @isString() form!: string
}
const events = { lead: LeadEvent }

@analytics({ events })
class Nothing {}
@analytics({ events, remember: 'visit' })
class ForTheVisit {}
@analytics({ events, remember: { days: 90 } })
class ForDays {}
@analytics({ events, autoStart: false })
class WhenThePageSays {}

class RefDto {
  @isString() ref!: string
}

@uiController('/')
class Site {
  constructor(private analytics: Analytics) {}
  @view('promo') promo() {
    return h('main', null)
  }
  @view('contacto') contact() {
    return h('main', null)
  }
  @action() async send({ ref }: RefDto) {
    await this.analytics.record('lead', { form: 'contact' }, { ref })
  }
}

let phones = 0
const phone = () => ({ 'User-Agent': `Mozilla/5.0 (iPhone ${++phones}) Mobile` })
const asked = () => container.resolve(Analytics)
const idOf = (visit: IUiVisit) => visit.headers['X-Wabot-Visit']!.split('.')[0]

function withSite(metadata: IConstructor<any>, run: (ui: UiHarness) => Promise<void>) {
  return async () => {
    const ui = await createUiHarness({ controllers: [Site], analytics: metadata })
    try {
      await run(ui)
    } finally {
      await ui.close()
    }
  }
}

function remember(ui: UiHarness, level: unknown, { headers }: IUiVisit) {
  return fetch(`${ui.url}/_wabot/visit`, {
    method: 'POST',
    headers: { ...headers, 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify({ remember: level, visit: headers['X-Wabot-Visit'] }),
  })
}

describe('what the browser of a visitor keeps', () => {
  test(
    "'none': nothing",
    withSite(Nothing, async (ui) => {
      const visit = await ui.visit('/promo?gclid=a', { headers: phone() })
      assert.equal(visit.headers.Cookie, undefined)
    }),
  )

  test(
    "'visit': the page is told to keep its id",
    withSite(ForTheVisit, async (ui) => {
      const answer = await fetch(`${ui.url}/_wabot/visit`, {
        method: 'POST',
        headers: { ...phone(), 'Sec-Fetch-Site': 'same-origin' },
        body: JSON.stringify({ page: { url: `${ui.url}/promo`, referrer: '' } }),
      })
      assert.equal(answer.headers.getSetCookie().length, 0)
      assert.equal((await answer.json()).keep, true)
    }),
  )

  test(
    '{ days }: a cookie that scripts do not read, and the lead of another day is exact',
    withSite(ForDays, async (ui) => {
      const who = phone()
      const first = await ui.visit('/promo?gclid=b&utm_campaign=Mayo', { headers: who })
      const cookie = first.headers.Cookie!
      assert.match(cookie, /^wabot_visitor=[\w-]{22}$/)

      // Another day: its visit was long ago, and its address is another one.
      const stored = container.resolve(AnalyticsEventRepository)
      const [visit] = (await stored.findAll()).filter((event) => event.id === idOf(first))
      await asked().visits()
      for (const event of await stored.findAll()) {
        if (event.visit !== visit!.id) continue
        event['data'].at -= 5 * 24 * 60 * 60_000
        await stored.update(event)
      }
      const later = await ui.visit('/contacto', { headers: { ...phone(), Cookie: cookie } })
      assert.notEqual(idOf(later), idOf(first))
      const { 'X-Wabot-Visit': _token, ...onlyCookie } = later.headers
      await ui.action('/_action/send', { ref: 'mayo' }, { headers: onlyCookie })
      const origin = await asked().originOf('mayo')
      assert.equal(origin?.campaign, 'Mayo')
      assert.equal(origin?.certainty, 'exact')
    }),
  )

  test(
    'somebody new with a cookie does not get the visit of who looks the same',
    withSite(ForDays, async (ui) => {
      const who = phone()
      const one = await ui.visit('/promo?gclid=c', { headers: who })
      const other = await ui.visit('/contacto', { headers: who })
      assert.notEqual(idOf(one), idOf(other))
      await ui.action('/_action/send', { ref: 'other' }, { headers: other.headers })
      assert.equal((await asked().originOf('other'))?.channel, 'direct')
    }),
  )

  test(
    'a page raises it in the middle of a visit, and lowers it',
    withSite(Nothing, async (ui) => {
      const who = phone()
      const visit = await ui.visit('/promo?gclid=d&utm_campaign=Junio', { headers: who })
      const raised = await remember(ui, { days: 30 }, visit)
      const [set] = raised.headers.getSetCookie()
      assert.match(set!, /^wabot_visitor=[\w-]{22}; Max-Age=2592000;.*HttpOnly; SameSite=Lax/)
      const Cookie = set!.split(';')[0]!

      const next = await ui.visit('/contacto', { headers: { ...phone(), Cookie } })
      assert.equal(idOf(next), idOf(visit))
      assert.match(next.headers['X-Wabot-Visit']!, /\.e$/)

      const lowered = await remember(ui, 'none', next)
      assert.match(
        lowered.headers.getSetCookie()[0]!,
        /^wabot_visitor=; .*Expires=Thu, 01 Jan 1970/,
      )
      const without = await ui.visit('/contacto', {
        headers: { 'User-Agent': next.headers['User-Agent']! },
      })
      assert.equal(without.headers.Cookie, undefined)
      assert.equal(idOf(without), idOf(visit))
    }),
  )

  test(
    'lowered below what the app does by default, it is not remembered again',
    withSite(ForDays, async (ui) => {
      const visit = await ui.visit('/promo', { headers: phone() })
      const lowered = await remember(ui, 'none', visit)
      const Cookie = lowered.headers.getSetCookie()[0]!.split(';')[0]!
      assert.equal(Cookie, 'wabot_visitor=none')
      const next = await ui.visit('/contacto', { headers: { ...phone(), Cookie } })
      assert.equal(next.headers.Cookie, Cookie)
    }),
  )

  test(
    'autoStart: false: what the page does not say is not looked for',
    withSite(WhenThePageSays, async (ui) => {
      assert.match((await ui.get('/promo')).text, /"auto":false/)
      const who = phone()
      const before = (await asked().actions()).reduce((sum, { times }) => sum + times, 0)
      await ui.visit('/promo?gclid=e', { headers: who })
      // Without its id: another person, as far as the page says.
      const Referer = `${ui.url}/promo?gclid=e`
      await ui.action('/_action/send', { ref: 'quiet' }, { headers: { ...who, Referer } })
      assert.equal(await asked().originOf('quiet'), undefined)
      assert.equal((await asked().conversions({ limit: 1 }))[0]!.ref, 'quiet')
      const after = (await asked().actions()).reduce((sum, { times }) => sum + times, 0)
      assert.equal(after, before)
    }),
  )
})

test(
  'the reports, and the same ones once the detail is deleted',
  withSite(Nothing, async (ui) => {
    const who = phone()
    const visit = await ui.visit('/promo?gclid=z&utm_campaign=Julio&utm_id=9', { headers: who })
    await ui.visit('/contacto', {
      headers: who,
      referrer: `${ui.url}/promo?gclid=z&utm_campaign=Julio&utm_id=9`,
    })
    await ui.action('/_action/send', { ref: 'julio' }, { headers: visit.headers })
    await fetch(`${ui.url}/_wabot/visit`, {
      method: 'POST',
      headers: { ...who, 'Sec-Fetch-Site': 'same-origin' },
      body: JSON.stringify({ click: { name: 'comprar', text: 'Comprar', path: '/promo' } }),
    })

    const today = new Date().toISOString().slice(0, 10)
    const answers = async () => ({
      byDay: await asked().visits(),
      byPage: await asked().visits({ by: 'page' }),
      byDevice: await asked().visits({ by: 'device' }),
      origins: await asked().origins(),
      campaigns: await asked().campaigns(),
      clicks: await asked().clicks(),
      actions: await asked().actions(),
    })
    const before = await answers()
    assert.equal(before.byDay.rows.length, 30)
    assert.equal(before.byDay.rows.at(-1)!.key, today)
    assert.equal(before.byDay.rows.at(-1)!.visits, before.byDay.visits)
    assert.deepEqual(before.byPage.rows.map(({ key }) => key).sort(), ['/contacto', '/promo'])
    assert.equal(before.byDevice.rows[0]!.key, 'mobile')
    const july = before.campaigns.find(({ campaign }) => campaign === 'Julio')!
    assert.deepEqual(july, {
      channel: 'paid_search',
      source: 'google',
      campaign: 'Julio',
      campaignId: '9',
      visits: { total: 1, probable: 0 },
      dailyVisitors: 1,
      conversions: { lead: { total: 1, probable: 0 } },
    })
    assert.ok(!before.campaigns.some(({ channel }) => channel === 'direct'))
    assert.ok(
      before.origins.some(({ channel }) => channel === 'unknown'),
      'the one without visit',
    )
    assert.deepEqual(before.clicks, [
      { name: 'comprar', text: 'Comprar', path: '/promo', times: 1 },
    ])
    assert.equal(before.actions[0]!.name, 'send')

    const stored = container.resolve(AnalyticsEventRepository)
    const days = container.resolve(AnalyticsDayRepository)
    await keepOnlyTotals(addDays(today, 1), stored, days)
    assert.equal((await stored.findAll()).length, 0)
    assert.deepEqual(await answers(), before)
    await keepOnlyTotals(addDays(today, 1), stored, days)
    assert.deepEqual(await answers(), before)
  }),
)

test('the days of a question are checked', async () => {
  await assert.rejects(asked().visits({ from: '2027-02-31' }), /2027-01-31/)
  await assert.rejects(asked().visits({ from: '2027-02-01', to: '2027-01-01' }), /after/)
  await assert.rejects(asked().visits({ from: '1900-01-01' }), /ten years/)
})

test('the CSV has nothing that a spreadsheet runs', async () => {
  const ui = await createUiHarness({ controllers: [Site], analytics: Nothing })
  const visit = await ui.visit('/promo?utm_source=x&utm_campaign=%3DHYPERLINK(%22http://x%22)', {
    headers: phone(),
  })
  await ui.action('/_action/send', { ref: '+1' }, { headers: visit.headers })
  const [head, row] = (await asked().conversionsCsv({ limit: 1 })).split('\r\n')
  assert.match(head!, /^at,name,ref,.*click_id,click_at/)
  assert.ok(row!.includes(`,'+1,`) && row!.includes(`"'=HYPERLINK(""http://x"")"`), row)
  await ui.close()
})

test('what a user did, exported and deleted', async () => {
  class Data {
    @isString() userId!: string
  }
  @analytics({ visitorData: Data, events })
  class WithUser {
    visitorData() {
      return { userId: 'ana' }
    }
  }
  const ui = await createUiHarness({ controllers: [Site], analytics: WithUser })
  const visit = await ui.visit('/promo?gclid=u', { headers: phone() })
  await ui.action('/_action/send', { ref: 'of-ana' }, { headers: visit.headers })
  const journey = await asked().journey('ana')
  assert.deepEqual(journey.map(({ kind }) => kind).sort(), ['action', 'lead', 'page', 'visit'])
  const all = await asked().exportUser('ana')
  assert.equal(all.events.length, 3)
  assert.equal(all.conversions.length, 1)
  await asked().deleteUser('ana')
  assert.deepEqual(await asked().exportUser('ana'), { events: [], conversions: [] })
  await asked().deleteRef('mayo')
  assert.equal(await asked().originOf('mayo'), undefined)
  await ui.close()
})

test('what is wrong in @analytics is said at startup', () => {
  const store = new AnalyticsMetadataStore()
  class Empty {}
  const save =
    (config: any, constructor: any = class Bad {}) =>
    () =>
      store.save({ constructor, config })
  assert.throws(save({ timeZone: 'Bogota' }), /'Bogota' is not a time zone/)
  assert.throws(save({ remember: { days: 900 } }), /from 1 to 400/)
  assert.throws(save({ keepDays: 0 }), /keepDays/)
  assert.throws(save({ events: { lead: Empty } }), /Empty has no validators/)
  assert.throws(save({ visitorData: LeadEvent }), /needs the method visitorData/)
  assert.throws(
    save(
      {},
      class {
        visitorData() {}
      },
    ),
    /say its class/,
  )
  save({}, class A {})()
  save({}, class B {})()
  assert.throws(() => store.active(), /Only one class can have @analytics.*A, B/)
})
