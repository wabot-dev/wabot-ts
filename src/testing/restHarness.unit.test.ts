import assert from 'node:assert/strict'
import test, { after } from 'node:test'

import { apiKeyGuard, ApiKeyRepository, jwtGuard } from '@/addon/auth'
import { Auth } from '@/core/auth'
import { isNotEmpty, isString } from '@/core/validation'
import { onGet, onPost, rateLimit, restController } from '@/feature/rest-controller'

import { TestApiKeyRepository } from './auth'
import { createRestHarness, RestHarness } from './restHarness'

class CreateItemRequest {
  @isString()
  @isNotEmpty()
  name: string = ''
}

@restController('/api/items')
class ItemsController {
  constructor(private auth: Auth<{ userId: string }>) {}

  @onGet('/public')
  async list() {
    return { items: ['a', 'b'] }
  }

  @onGet('/limited')
  @rateLimit({ limit: 1, windowSeconds: 60 })
  async limited() {
    return { ok: true }
  }

  @onPost()
  async create(req: CreateItemRequest) {
    return { created: req.name }
  }

  @onGet('/secret')
  @jwtGuard()
  async secret() {
    return { userId: this.auth.require().userId }
  }

  @onGet('/api-secret')
  @apiKeyGuard()
  async apiSecret() {
    return { userId: this.auth.require().userId }
  }
}

// A guard on the class protects every endpoint; method guards run after it.
@restController('/api/admin')
@jwtGuard()
class AdminController {
  constructor(private auth: Auth<{ userId: string }>) {}

  @onGet('/whoami')
  async whoami() {
    return { userId: this.auth.require().userId }
  }

  @onGet('/keys')
  @apiKeyGuard()
  async keys() {
    return { ok: true }
  }
}

const apiKeys = new TestApiKeyRepository<{ userId: string }>()
let harness: RestHarness

test.before(async () => {
  harness = await createRestHarness({
    controllers: [ItemsController, AdminController],
    jwt: true,
    register: [[ApiKeyRepository, apiKeys]],
  })
})

after(async () => {
  await harness.close()
})

test('serves a public endpoint', async () => {
  const res = await harness.request('GET', '/api/items/public')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { items: ['a', 'b'] })
})

test('@rateLimit works without registering a limiter: one in memory per harness', async () => {
  assert.equal((await harness.request('GET', '/api/items/limited')).status, 200)
  assert.equal((await harness.request('GET', '/api/items/limited')).status, 429)
})

test('validates the request model and returns 400 with details', async () => {
  const ok = await harness.request('POST', '/api/items', { body: { name: 'thing' } })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body, { created: 'thing' })

  const bad = await harness.request('POST', '/api/items', { body: {} })
  assert.equal(bad.status, 400)
})

test('jwtGuard rejects requests without a token', async () => {
  const res = await harness.request('GET', '/api/items/secret')
  assert.equal(res.status, 401)
})

test('jwtGuard rejects a token signed with another secret', async () => {
  const res = await harness.request('GET', '/api/items/secret', {
    headers: { Authorization: `Bearer ${harness.jwt!.signInvalid({ userId: 'u1' })}` },
  })
  assert.equal(res.status, 401)
})

test('as(authInfo) passes the real jwtGuard and exposes Auth', async () => {
  const res = await harness.as({ userId: 'u1' }).request('GET', '/api/items/secret')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { userId: 'u1' })
})

test('apiKeyGuard works against the in-RAM TestApiKeyRepository', async () => {
  const secret = await apiKeys.addKey({ userId: 'u2' })

  const ok = await harness.request('GET', '/api/items/api-secret', {
    headers: { Authorization: `Api-Key ${secret}` },
  })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body, { userId: 'u2' })

  const bad = await harness.request('GET', '/api/items/api-secret', {
    headers: { Authorization: 'Api-Key sk_invalid' },
  })
  assert.equal(bad.status, 401)
})

test('a guard on the controller class protects every endpoint', async () => {
  assert.equal((await harness.request('GET', '/api/admin/whoami')).status, 401)

  const ok = await harness.as({ userId: 'u3' }).request('GET', '/api/admin/whoami')
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body, { userId: 'u3' })
})

test('class guards run before method guards', async () => {
  const secret = await apiKeys.addKey({ userId: 'u4' })
  // The api key alone does not pass the class-level jwtGuard.
  const res = await harness.request('GET', '/api/admin/keys', {
    headers: { Authorization: `Api-Key ${secret}` },
  })
  assert.equal(res.status, 401)
  assert.match(res.body.error.message, /token/i)
})
