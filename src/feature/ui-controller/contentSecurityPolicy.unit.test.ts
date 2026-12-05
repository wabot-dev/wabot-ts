import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'
import { h } from 'preact'

import {
  contentSecurityPolicy,
  SensitivePageGuard,
  uiController,
  view,
} from '@/feature/ui-controller'
import { createUiHarness, UiHarness } from '@/testing'

function directives(header: string): Record<string, string[]> {
  return Object.fromEntries(
    header.split('; ').map((part) => {
      const [name, ...sources] = part.split(' ')
      return [name!, sources]
    }),
  )
}

describe('contentSecurityPolicy', () => {
  test('none unless a layer declares one: the framework adds no CSP on its own', () => {
    assert.equal(contentSecurityPolicy([undefined, undefined]), undefined)
  })

  test('a safe base, plus the sources of each layer', () => {
    const policy = directives(
      contentSecurityPolicy([
        { 'img-src': ['https:'], 'font-src': ['https://fonts.gstatic.com'] },
        { 'img-src': ['https:', 'blob:'] },
      ])!,
    )
    assert.deepEqual(policy['script-src'], ["'self'"])
    assert.deepEqual(policy['img-src'], ["'self'", 'data:', 'https:', 'blob:'])
    assert.deepEqual(policy['font-src'], ["'self'", 'https://fonts.gstatic.com'])
    assert.deepEqual(policy['object-src'], ["'none'"])
    assert.deepEqual(policy['base-uri'], ["'none'"])
    assert.deepEqual(policy['frame-ancestors'], ["'self'"])
  })

  test("'none' replaces a directive; a source to an empty one replaces 'none'", () => {
    const policy = directives(
      contentSecurityPolicy([{ 'frame-ancestors': ["'none'"], 'object-src': ["'self'"] }])!,
    )
    assert.deepEqual(policy['frame-ancestors'], ["'none'"])
    assert.deepEqual(policy['object-src'], ["'self'"])
  })

  test('a source with a space or ; is refused at startup: it would inject a directive', () => {
    assert.throws(
      () => contentSecurityPolicy([{ 'img-src': ["https: ; script-src 'unsafe-eval'"] }]),
      /is not one source/,
    )
    assert.throws(() => contentSecurityPolicy([{ 'img src': ['https:'] }]), /not a directive/)
  })

  test('the live-reload allowance is only for the dev server', () => {
    const dev = directives(contentSecurityPolicy([{}], { dev: true })!)
    assert.ok(dev['script-src']!.includes("'unsafe-inline'"))
    const prod = directives(contentSecurityPolicy([{}])!)
    assert.ok(!prod['script-src']!.includes("'unsafe-inline'"))
  })
})

@uiController({ path: '/pub', csp: { 'img-src': ['https:'] } })
class PublicController {
  @view({ path: 'form', csp: { 'font-src': ['https://fonts.gstatic.com'] } })
  form() {
    return h('main', null, 'form')
  }

  @view({ path: 'plain' })
  plain() {
    return h('main', null, 'plain')
  }
}

@uiController({ path: '/no-csp' })
class NoCspController {
  @view()
  index() {
    return h('main', null, 'no csp')
  }
}

@uiController({ path: '/secret', csp: {}, middlewares: [SensitivePageGuard] })
class SecretController {
  @view()
  index() {
    return h('main', null, 'secret')
  }
}

let harness: UiHarness

before(async () => {
  harness = await createUiHarness({
    controllers: [PublicController, NoCspController, SecretController],
  })
})

after(async () => {
  await harness.close()
})

test('a controller csp goes with every page, and a view csp adds to it', async () => {
  const form = await harness.get('/pub/form')
  const policy = directives(form.headers.get('content-security-policy')!)
  assert.deepEqual(policy['img-src'], ["'self'", 'data:', 'https:'])
  assert.deepEqual(policy['font-src'], ["'self'", 'https://fonts.gstatic.com'])
  assert.equal(form.headers.get('x-content-type-options'), 'nosniff')

  const plain = await harness.get('/pub/plain')
  const plainPolicy = directives(plain.headers.get('content-security-policy')!)
  assert.deepEqual(plainPolicy['font-src'], ["'self'"], 'the view csp is its own')
})

test('a page without csp gets none', async () => {
  const page = await harness.get('/no-csp')
  assert.equal(page.headers.get('content-security-policy'), null)
})

test('with SensitivePageGuard, both policies go: the browser enforces each', async () => {
  const page = await harness.get('/secret')
  const header = page.headers.get('content-security-policy')!
  assert.match(header, /script-src 'self'/)
  assert.match(header, /, frame-ancestors 'none'; base-uri 'none'$/)
})
