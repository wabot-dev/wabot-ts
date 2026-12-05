import assert from 'node:assert/strict'
import test from 'node:test'
import type { AddressInfo } from 'node:net'

import { HttpServerProvider } from '../http'
import { ExpressProvider, parseTrustProxy } from './ExpressProvider'

test('WABOT_TRUST_PROXY reads as a hop count, true/false or a list of addresses', () => {
  assert.equal(parseTrustProxy(undefined), undefined)
  assert.equal(parseTrustProxy(' '), undefined)
  assert.equal(parseTrustProxy('1'), 1)
  assert.equal(parseTrustProxy('true'), true)
  assert.equal(parseTrustProxy('false'), false)
  assert.equal(parseTrustProxy('loopback, 10.0.0.0/8'), 'loopback, 10.0.0.0/8')
})

async function ipSeen(trustProxy: string | undefined): Promise<string> {
  const previous = process.env.WABOT_TRUST_PROXY
  if (trustProxy === undefined) delete process.env.WABOT_TRUST_PROXY
  else process.env.WABOT_TRUST_PROXY = trustProxy
  const http = new HttpServerProvider()
  try {
    const app = new ExpressProvider(http).getExpress()
    app.get('/ip', (req, res) => {
      res.json({ ip: req.ip })
    })
    const server = http.getHttpServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const response = await fetch(`http://127.0.0.1:${port}/ip`, {
      headers: { 'X-Forwarded-For': '203.0.113.7' },
    })
    return ((await response.json()) as { ip: string }).ip
  } finally {
    if (previous === undefined) delete process.env.WABOT_TRUST_PROXY
    else process.env.WABOT_TRUST_PROXY = previous
    await new Promise((resolve) => http.getHttpServer().close(resolve))
  }
}

test('behind a trusted proxy, req.ip is the client from X-Forwarded-For', async () => {
  assert.equal(await ipSeen('1'), '203.0.113.7')
  assert.equal(await ipSeen('loopback'), '203.0.113.7')
})

test('without WABOT_TRUST_PROXY, X-Forwarded-For is ignored: anyone could send it', async () => {
  assert.match(await ipSeen(undefined), /127\.0\.0\.1$/)
})
