import assert from 'node:assert/strict'
import test from 'node:test'
import { type Request } from 'express'

import { isSameOriginRequest } from './SensitivePageGuard'

const request = (headers: Record<string, string>) =>
  ({ get: (name: string) => headers[name.toLowerCase()] }) as unknown as Request

test('Fetch Metadata decides when the browser sends it', () => {
  assert.equal(isSameOriginRequest(request({ 'sec-fetch-site': 'same-origin' })), true)
  assert.equal(isSameOriginRequest(request({ 'sec-fetch-site': 'same-site' })), false)
  assert.equal(isSameOriginRequest(request({ 'sec-fetch-site': 'cross-site' })), false)
})

test('without Fetch Metadata, Origin is compared with the request host', () => {
  const host = 'crm.acme.co'
  assert.equal(isSameOriginRequest(request({ origin: 'https://crm.acme.co', host })), true)
  assert.equal(isSameOriginRequest(request({ origin: 'https://evil.test', host })), false)
  assert.equal(isSameOriginRequest(request({ origin: 'null', host })), false)
})

test('or with the app origin it is given, exactly', () => {
  const app = 'https://crm.acme.co'
  assert.equal(isSameOriginRequest(request({ origin: app }), app), true)
  assert.equal(isSameOriginRequest(request({ origin: 'http://crm.acme.co' }), app), false)
})

test('a request with neither header is not from a page of this site', () => {
  assert.equal(isSameOriginRequest(request({ host: 'crm.acme.co' })), false)
})
