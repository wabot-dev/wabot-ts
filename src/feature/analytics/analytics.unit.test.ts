import '@/addon/analytics'

import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'
import { h } from 'preact'

import { Auth } from '@/core/auth'
import { CustomError } from '@/core/error'
import { container, Container, injectable, singleton } from '@/core/injection'
import { isIn, isNumber, isOptional, isString } from '@/core/validation'
import { IMiddleware } from '@/feature/rest-controller'
import {
  action,
  redirect,
  SensitivePageGuard,
  uiController,
  uiMiddleware,
  view,
} from '@/feature/ui-controller'
import { createUiHarness, UiHarness, useMemoryRepositories } from '@/testing'
import { Head } from '@/addon/ui/preact/Head'
import { PageData } from '@/addon/ui/preact/PageData'
import {
  Analytics,
  analytics,
  AnalyticsConversionRepository,
  AnalyticsEventRepository,
  IAnalytics,
} from '.'

useMemoryRepositories()

interface ISession {
  userId: string
  plan: string
}

/** The session is the header `X-User`, here. */
@injectable()
class ReadSession implements IMiddleware {
  async handle(req: any, _res: any, requestContainer: Container) {
    const [userId, plan] = (req.get('x-user') ?? '').split(':')
    if (!userId) throw new CustomError({ httpCode: 401, message: 'Nobody signed in' })
    requestContainer.resolve<Auth<ISession>>(Auth).assign({ userId, plan })
  }
}

class VisitorData {
  @isOptional() @isString() userId?: string
  @isOptional() @isIn(['free', 'pro']) plan?: string
}

class LeadEvent {
  @isString() form!: string
}

class SaleEvent {
  @isNumber() value!: number
}

@analytics({
  visitorData: VisitorData,
  events: { lead: LeadEvent, sale: SaleEvent },
  middlewares: [ReadSession],
  timeZone: 'America/Bogota',
})
class ShopAnalytics implements IAnalytics<VisitorData> {
  constructor(private auth: Auth<ISession & { email: string }>) {}

  visitorData() {
    if (!this.auth.isAssigned()) return {}
    const { userId, plan } = this.auth.require()
    return { userId, plan, email: 'ana@example.com' }
  }
}

type ShopEvents = { lead: LeadEvent; sale: SaleEvent }

/** One for the whole app, so it has nothing of any request. */
@singleton()
class Leads {
  constructor(private analytics: Analytics<ShopEvents>) {}

  add(ref: string) {
    return this.analytics.record('lead', { form: 'contact' }, { ref })
  }
}

class ContactDto {
  @isString() ref!: string
}

@uiController('/')
class Shop {
  constructor(private leads: Leads) {}

  @view('promo')
  promo() {
    return h(
      'main',
      null,
      'Promo',
      h(PageData as any, { category: 'shoes' }),
      h(Head, { title: 'Promo' }),
    )
  }

  @view({ path: 'contacto', static: true })
  contact() {
    return h('form', null)
  }

  @view('productos/:id')
  product() {
    return h('main', null, 'Producto')
  }

  @view('viejo')
  old() {
    return redirect('/contacto')
  }

  @view('viejo-con-campana')
  kept() {
    return redirect('/contacto?a=1', { keepCampaign: true })
  }

  @view({ path: 'sin-medir', analytics: false })
  apart() {
    return h('main', null)
  }

  @action()
  async send({ ref }: ContactDto) {
    await this.leads.add(ref)
    return { ok: true }
  }

  @action()
  async plainForm({ ref }: ContactDto) {
    await this.leads.add(ref)
    return redirect('/contacto')
  }
}

@uiController({ path: '/cuenta', middlewares: [ReadSession] })
class Account {
  constructor(private leads: Leads) {}

  @view('pedidos/:id')
  order() {
    return h('main', null, 'Pedido')
  }

  @action()
  async buy({ ref }: ContactDto) {
    await this.leads.add(ref)
  }
}

@uiController({ path: '/clave', middlewares: [SensitivePageGuard] })
class Password {
  @view()
  index() {
    return h('main', null)
  }

  @view({ path: 'medida', analytics: true })
  @uiMiddleware(SensitivePageGuard)
  measured() {
    return h('main', null)
  }

  @action()
  change() {}
}

describe('analytics in the pages', () => {
  let ui: UiHarness
  let asked: Analytics<ShopEvents>
  const phone = (n: number) => ({
    headers: { 'User-Agent': `Mozilla/5.0 (iPhone ${n}) Mobile Safari` },
  })

  before(async () => {
    ui = await createUiHarness({ controllers: [Shop, Account, Password], analytics: ShopAnalytics })
    asked = container.resolve(Analytics) as Analytics<ShopEvents>
  })
  after(() => ui.close())

  const events = async (kind: string, path?: string) => {
    await asked.visits()
    const all = await container.resolve(AnalyticsEventRepository).findAll()
    return all.filter((event) => event.kind === kind && (!path || event.path === path))
  }

  test('a lead has the campaign of the page where the ad arrived', async () => {
    const visit = await ui.visit('/promo?gclid=CjAb_1&utm_campaign=Zapatos&token=secreto', {
      referrer: 'https://www.google.com/',
      ...phone(1),
    })
    assert.match(visit.headers['X-Wabot-Visit']!, /^[\w-]{22}\.e$/)
    await ui.action('/_action/send', { ref: 'lead-1' }, { headers: visit.headers })

    const origin = await asked.originOf('lead-1')
    assert.equal(origin?.channel, 'paid_search')
    assert.equal(origin?.campaign, 'Zapatos')
    assert.equal(origin?.click?.id, 'CjAb_1')
    assert.equal(origin?.certainty, 'exact')
    assert.equal(origin?.landing, '/promo')

    const [page] = await events('page', '/promo')
    assert.deepEqual(page!.page, { category: 'shoes' })
    const [called] = await events('action')
    assert.equal(called!.name, 'send')
    assert.equal(called!.visit, page!.visit)
    const all = JSON.stringify(await container.resolve(AnalyticsEventRepository).findAll())
    assert.ok(!all.includes('secreto'), 'the other parameters are not stored')
    assert.ok(!all.includes('127.0.0.1'), 'nor the address')
  })

  test('the sale of that lead, recorded from anywhere, has the same one', async () => {
    await asked.record('sale', { value: 120 }, { ref: 'lead-1' })
    const [sale] = await asked.conversions({ name: 'sale' })
    assert.equal(sale!.origin?.campaign, 'Zapatos')
    assert.deepEqual(sale!.values, { value: 120 })
  })

  test('two pages later, without anything in the browser, it is probable', async () => {
    const who = phone(2)
    await ui.visit('/promo?gclid=Dos&utm_campaign=Botas', who)
    await ui.visit('/productos/7', { referrer: `${ui.url}/otra`, ...who })
    // Its browser says nothing of the visit, as a plain form of a page without script.
    await ui.action('/_action/send', { ref: 'lead-2' }, who)
    const origin = await asked.originOf('lead-2')
    assert.equal(origin?.campaign, 'Botas')
    assert.equal(origin?.certainty, 'probable')
    assert.equal(
      (await events('visit')).filter((visit) => visit.origin?.campaign === 'Botas').length,
      1,
    )
  })

  test('in the page after the landing it is exact: the browser says which one that was', async () => {
    const who = phone(3)
    await ui.visit('/promo?gclid=Tres&utm_campaign=Sandalias', who)
    const referrer = `${ui.url}/promo?gclid=Tres&utm_campaign=Sandalias`
    const next = await ui.visit('/contacto', { referrer, ...who })
    await ui.action('/_action/send', { ref: 'lead-3' }, { headers: next.headers })
    const origin = await asked.originOf('lead-3')
    assert.equal(origin?.campaign, 'Sandalias')
    assert.equal(origin?.certainty, 'exact')
    assert.equal(
      (await events('visit')).filter((visit) => visit.origin?.campaign === 'Sandalias').length,
      1,
    )
  })

  test('two phones that look the same, each with its own ad', async () => {
    const who = phone(4)
    await ui.visit('/promo?gclid=A4', who)
    await ui.visit('/promo?gclid=B4', who)
    const referrer = `${ui.url}/promo?gclid=A4`
    const first = await ui.visit('/contacto', { referrer, ...who })
    await ui.action('/_action/send', { ref: 'lead-4' }, { headers: first.headers })
    assert.equal((await asked.originOf('lead-4'))?.click?.id, 'A4')
  })

  test('a plain form says its visit in a field, which the app does not see', async () => {
    const visit = await ui.visit('/promo?gclid=Cinco', phone(5))
    const { 'X-Wabot-Visit': token, ...headers } = visit.headers
    const sent = await fetch(`${ui.url}/_action/plainForm`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ref: 'lead-5', _wabot_visit: token! }),
      redirect: 'manual',
    })
    assert.equal(sent.status, 302)
    const origin = await asked.originOf('lead-5')
    assert.equal(origin?.click?.id, 'Cinco')
    assert.equal(origin?.certainty, 'exact')
  })

  test('a lead sent before the page knows its visit: the browser says which page it was', async () => {
    const from = (query: string) => ({ ...phone(30).headers, Referer: `${ui.url}/promo${query}` })
    const headers = from('?gclid=Ya&utm_campaign=Rapido')
    await ui.action('/_action/send', { ref: 'quick-1' }, { headers })
    const origin = await asked.originOf('quick-1')
    assert.equal(origin?.campaign, 'Rapido')
    assert.equal(origin?.certainty, 'exact')
    assert.equal(origin?.landing, undefined)

    // Its visit was counted meanwhile: it is that one, and for sure.
    await ui.visit('/promo?gclid=Ya&utm_campaign=Rapido', phone(30))
    await ui.action('/_action/send', { ref: 'quick-2' }, { headers })
    assert.equal((await asked.originOf('quick-2'))?.landing, '/promo')
    assert.equal((await asked.originOf('quick-2'))?.certainty, 'exact')

    // What the page says of its visit goes first, and another site says nothing.
    const other = await ui.visit('/promo?gclid=Otra', phone(31))
    await ui.action(
      '/_action/send',
      { ref: 'quick-3' },
      { headers: { ...headers, ...other.headers } },
    )
    assert.equal((await asked.originOf('quick-3'))?.click?.id, 'Otra')
    const foreign = { ...phone(32).headers, Referer: 'https://other.co/?gclid=Ajena' }
    await ui.action('/_action/send', { ref: 'quick-4' }, { headers: foreign })
    assert.equal(await asked.originOf('quick-4'), undefined)
  })

  test('a page that redirects does not lose the campaign, nor changes the address', async () => {
    const who = phone(6)
    const answer = await ui.get('/viejo?gclid=Seis&utm_campaign=Viejo', {
      ...who,
      redirect: 'manual',
    })
    assert.equal(answer.headers.get('location'), '/contacto')
    const visit = await ui.visit('/contacto', { referrer: 'https://www.google.com/', ...who })
    await ui.action('/_action/send', { ref: 'lead-6' }, { headers: visit.headers })
    const origin = await asked.originOf('lead-6')
    assert.equal(origin?.campaign, 'Viejo')
    assert.equal(origin?.certainty, 'probable')

    const kept = await ui.get('/viejo-con-campana?gclid=Seis&token=1', { redirect: 'manual' })
    assert.equal(kept.headers.get('location'), '/contacto?a=1&gclid=Seis')
  })

  test('coming back from the payment gateway does not change the origin', async () => {
    const visit = await ui.visit('/promo?gclid=Siete&utm_campaign=Pagos', phone(7))
    const back = await ui.visit('/contacto', {
      referrer: 'https://checkout.pasarela.co/',
      ...phone(7),
    })
    const idOf = (some: typeof visit) => some.headers['X-Wabot-Visit']!.split('.')[0]
    assert.equal(idOf(back), idOf(visit))
  })

  test('who signed in: stored with what was declared, and nothing else', async () => {
    const headers = { ...phone(8).headers, 'X-User': 'ana:pro' }
    const visit = await ui.visit('/cuenta/pedidos/8823', { headers })
    const [page] = await events('page', '/cuenta/pedidos/:id')
    assert.deepEqual(page!.own, { userId: 'ana', plan: 'pro' })
    assert.equal(page!.userId, 'ana')
    await ui.action('/cuenta/_action/buy', { ref: 'order-1' }, { headers: visit.headers })
    const [bought] = await asked.conversions()
    assert.equal(bought!.userId, 'ana')
    const all = JSON.stringify(await container.resolve(AnalyticsEventRepository).findAll())
    assert.ok(!all.includes('8823') && !all.includes('ana@example.com'))
  })

  test('a user is recognized in another device, by its session', async () => {
    const ad = await ui.visit('/promo?gclid=Nueve&utm_campaign=Otro', {
      headers: { ...phone(9).headers, 'X-User': 'luis:free' },
    })
    assert.ok(ad.headers['X-Wabot-Visit'])
    await asked.visits()
    const laptop = {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows) Chrome', 'X-User': 'luis:free' },
    }
    const visit = await ui.visit('/contacto', laptop)
    assert.notEqual(visit.headers['X-Wabot-Visit'], ad.headers['X-Wabot-Visit'])
    await ui.action('/cuenta/_action/buy', { ref: 'order-9' }, { headers: visit.headers })
    const origin = await asked.originOf('order-9')
    assert.equal(origin?.campaign, 'Otro')
    assert.equal(origin?.certainty, 'exact')
  })

  test('which pages are measured', async () => {
    const has = async (path: string) => (await ui.get(path)).text.includes('/_wabot/visit.js?v=')
    assert.ok(await has('/promo'))
    assert.ok(await has('/clave/medida'))
    assert.ok(!(await has('/sin-medir')))
    assert.ok(!(await has('/clave')))
    const before = (await events('action')).length
    await ui.action('/clave/_action/change', {}, { headers: { 'Sec-Fetch-Site': 'same-origin' } })
    assert.equal((await events('action')).length, before)
  })

  test('the script is a file that browsers can keep', async () => {
    const url = /src="(\/_wabot\/visit\.js\?v=[\w-]+)"/.exec((await ui.get('/promo')).text)![1]!
    const script = await ui.get(url)
    assert.equal(script.status, 200)
    assert.match(script.headers.get('content-type')!, /javascript/)
    assert.match(script.headers.get('cache-control')!, /immutable/)
  })

  test('only takes what the pages of the site send, and not from robots', async () => {
    const count = async () => (await events('page')).length
    const before = await count()
    const send = (headers: Record<string, string>, body: string) =>
      fetch(`${ui.url}/_wabot/visit`, { method: 'POST', headers, body })
    const page = JSON.stringify({ page: { url: `${ui.url}/promo` } })
    const browser = { ...phone(20).headers, 'Sec-Fetch-Site': 'same-origin' }
    assert.equal((await send({ ...browser, 'Sec-Fetch-Site': 'cross-site' }, page)).status, 403)
    assert.equal((await send(phone(20).headers, page)).status, 403)
    assert.equal((await send({ ...browser, 'User-Agent': 'Googlebot/2.1' }, page)).status, 204)
    assert.equal((await send(browser, 'x'.repeat(20_000))).status, 400)
    for (const body of [
      '',
      '{',
      '[]',
      '{"page":5}',
      '{"page":{"url":"nada"}}',
      '{"click":{}}',
      '{"remember":"x"}',
    ]) {
      assert.ok((await send(browser, body)).status < 205, body)
    }
    assert.equal(await count(), before)
  })

  test('an event that is not declared, or not valid, does not break anything', async () => {
    const before = (await container.resolve(AnalyticsConversionRepository).findAll()).length
    await asked.record('other' as any, {} as any)
    await asked.record('sale', { value: 'mucho' } as any)
    await asked.visits()
    assert.equal((await container.resolve(AnalyticsConversionRepository).findAll()).length, before)
  })
})
