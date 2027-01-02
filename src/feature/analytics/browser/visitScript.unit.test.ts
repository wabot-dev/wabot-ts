import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { VISIT_SCRIPT, VISIT_SCRIPT_URL } from './visitScript'

/** As little of a browser as the script uses. */
function openPage({ info, kept }: { info: object | null; kept?: string }) {
  const sent: any[] = []
  const store = new Map(kept ? [['wabot-visit', kept]] : [])
  const listeners: Record<string, (event: any) => void> = {}
  const listen = (name: string, fn: (event: any) => void) => (listeners[name] = fn)
  const answer = { visit: `${'v'.repeat(22)}.e`, keep: false }

  class Element {
    dataset: Record<string, string> = {}
    id = ''
    innerText = ''
    href = ''
    constructor(readonly attributes: Record<string, string> = {}) {
      this.id = attributes.id ?? ''
      this.innerText = attributes.text ?? ''
      if (attributes.href) this.href = new URL(attributes.href, 'https://shop.co/promo').href
      if (attributes.track) this.dataset.track = attributes.track
    }
    getAttribute = (name: string) => this.attributes[name] ?? null
    closest = (selector: string): Element | null =>
      selector === '[data-track]' && !this.dataset.track ? null : this
  }
  class HTMLFormElement extends Element {
    fields: any[] = []
    querySelector = () => this.fields[0] ?? null
    append = (field: any) => this.fields.push(field)
  }
  const location = new URL('https://shop.co/promo?gclid=a')
  const page: Record<string, any> = {
    Element,
    HTMLFormElement,
    URL,
    Intl,
    Blob: class {
      constructor(readonly parts: string[]) {}
    },
    location,
    navigator: { sendBeacon: (_url: string, blob: any) => !!sent.push(JSON.parse(blob.parts[0])) },
    sessionStorage: {
      getItem: (name: string) => store.get(name) ?? null,
      setItem: (name: string, value: string) => store.set(name, value),
      removeItem: (name: string) => store.delete(name),
    },
    document: {
      referrer: 'https://www.google.com/',
      baseURI: location.href,
      getElementById: () => (info ? { textContent: JSON.stringify(info) } : null),
      createElement: () => ({}),
      addEventListener: listen,
    },
    fetch: async (_url: string, { body }: any) => {
      sent.push(JSON.parse(body))
      return { status: 200, json: async () => answer }
    },
    addEventListener: listen,
  }
  page.window = page
  // As a module: what it declares is its own, each time it loads.
  const code = `(() => {${VISIT_SCRIPT.replaceAll('export const', 'const')}return visitHeaders})()`
  const load = () => vm.runInNewContext(code, page)
  const visitHeaders = load()
  return {
    sent,
    store,
    answer,
    load,
    api: page.__wabotVisit,
    headers: () => ({ ...visitHeaders() }),
    settle: () => new Promise((resolve) => setTimeout(resolve, 5)),
    click: (attributes: Record<string, string>) =>
      listeners.click!({ target: new Element(attributes) }),
    submit(attributes: Record<string, string>, event: object = {}) {
      const form = new HTMLFormElement(attributes)
      listeners.submit!({ target: form, ...event })
      return form.fields[0]
    },
  }
}

test('says the page, and keeps its visit in memory only', async () => {
  const page = openPage({ info: { auto: true, data: { category: 'shoes' } } })
  await page.settle()
  assert.equal(page.sent.length, 1)
  const [{ page: seen }] = page.sent
  assert.equal(seen.url, 'https://shop.co/promo?gclid=a')
  assert.equal(seen.referrer, 'https://www.google.com/')
  assert.deepEqual(seen.data, { category: 'shoes' })
  assert.deepEqual(page.headers(), { 'X-Wabot-Visit': page.answer.visit })
  assert.equal(page.store.size, 0)

  // The next page without loading: who sent here is not said twice.
  page.api.page({ auto: true, path: '/app/:id' })
  await page.settle()
  assert.equal(page.sent[1].page.referrer, undefined)
  assert.equal(page.sent[1].page.path, '/app/:id')
  assert.equal(page.sent[1].visit, page.answer.visit)

  // Loaded by an island too: still one.
  page.load()
  await page.settle()
  assert.equal(page.sent.length, 2)
})

test('the name of a click', async () => {
  const names = (page: ReturnType<typeof openPage>) => {
    page.sent.length = 0
    page.click({ track: 'buy', id: 'b', text: 'Buy now' })
    page.click({ href: '/contact?x=1', id: 'c', text: 'Contact' })
    page.click({ href: 'https://wa.me/57300?text=hi', text: 'WhatsApp' })
    page.click({ href: 'mailto:ana@example.com', text: 'Ana' })
    page.click({ id: 'more', text: 'More' })
    page.click({ text: 'Call Ana' })
    return page.sent.map(({ click }) => [click.name, click.text])
  }
  const open = openPage({ info: { auto: true } })
  await open.settle()
  assert.deepEqual(names(open), [
    ['buy', 'Buy now'],
    ['/contact', 'Contact'],
    ['wa.me/57300', 'WhatsApp'],
    ['mailto:ana@example.com', 'Ana'],
    ['#more', 'More'],
    ['Call Ana', 'Call Ana'],
  ])
  // A page that not everybody sees: nothing that can say whose it is.
  const own = openPage({ info: { auto: true, path: '/clients/:id' } })
  await own.settle()
  assert.deepEqual(names(own), [
    ['buy', undefined],
    ['#c', undefined],
    ['wa.me', undefined],
    ['mailto:', undefined],
    ['#more', undefined],
  ])
})

test('a plain form to this same site says its visit', async () => {
  const page = openPage({ info: { auto: true } })
  await page.settle()
  const field = page.submit({ method: 'post', action: '/_action/contact' })
  assert.deepEqual({ ...field }, { type: 'hidden', name: '_wabot_visit', value: page.answer.visit })
  assert.equal(page.submit({ method: 'get', action: '/search' }), undefined)
  assert.equal(page.submit({ action: '/search' }), undefined)
  assert.equal(page.submit({ method: 'post', action: 'https://pay.co/' }), undefined)
  assert.equal(page.submit({ method: 'post', enctype: 'multipart/form-data' }), undefined)
  assert.equal(page.submit({ method: 'post' }, { defaultPrevented: true }), undefined)
})

test('only when the page says, and until it says', async () => {
  const page = openPage({ info: { auto: false } })
  page.click({ id: 'a' })
  await page.settle()
  assert.equal(page.sent.length, 0)
  page.api.start()
  page.api.start()
  await page.settle()
  assert.equal(page.sent.length, 1)
  page.api.stop()
  page.click({ id: 'a' })
  await page.settle()
  assert.equal(page.sent.length, 1)
  assert.deepEqual(page.headers(), { 'X-Wabot-Visit': 'off' })
})

test('keeps the visit in the tab if the server says so, and lets it go', async () => {
  const page = openPage({ info: { auto: true } })
  page.answer.keep = true
  await page.settle()
  assert.equal(page.store.get('wabot-visit'), page.answer.visit)
  const next = openPage({ info: { auto: true }, kept: page.answer.visit })
  await next.settle()
  assert.equal(next.sent[0].visit, page.answer.visit)
  next.answer.keep = false
  await next.api.remember('none')
  assert.equal(next.store.size, 0)
})

test('a page that is not measured says nothing', async () => {
  const page = openPage({ info: null })
  page.click({ id: 'a' })
  await page.settle()
  assert.equal(page.sent.length, 0)
  assert.deepEqual(page.headers(), {})
  assert.match(VISIT_SCRIPT_URL, /^\/_wabot\/visit\.js\?v=[\w-]{10}$/)
})
