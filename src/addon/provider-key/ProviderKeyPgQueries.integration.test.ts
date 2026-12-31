// Needs DATABASE_URL.
import '@/addon/provider-key'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, describe } from 'node:test'

import { container } from '@/core/injection'
import { PgRepositoryAdapter } from '@/feature/pg'
import { ProviderKey, ProviderKeyRepository } from '@/feature/provider-key'
import { RepositoryAdapterRegistry } from '@/feature/repository'
import { Pool } from 'pg'

const url = process.env.DATABASE_URL

describe('ProviderKeyPgQueries', { skip: !url && 'DATABASE_URL is not set' }, () => {
  let pool: Pool
  let repo: ProviderKeyRepository

  before(() => {
    pool = new Pool({ connectionString: url })
    container.registerInstance(Pool, pool)
    container.resolve(RepositoryAdapterRegistry).setDefault(new PgRepositoryAdapter(pool))
    repo = container.resolve(ProviderKeyRepository)
  })
  after(() => pool.end())

  async function create(metadata: Record<string, string>) {
    const key = new ProviderKey({
      provider: 'openai',
      hint: '1234',
      context: randomUUID(),
      sealedKey: 'sealed',
      status: 'active',
      metadata,
    })
    await repo.create(key)
    return key
  }

  test('finds the keys by their metadata', async () => {
    const team = randomUUID()
    const key = await create({ team, use: 'calls' })
    await create({ team: randomUUID(), use: 'calls' })
    const ids = async (metadata: Record<string, string>) =>
      (await repo.findByMetadata(metadata)).map(({ id }) => id)
    assert.deepEqual(await ids({ team }), [key.id])
    assert.deepEqual(await ids({ team, use: 'calls' }), [key.id])
    assert.deepEqual(await ids({ team, use: 'chats' }), [])
    assert.deepEqual(await ids({ team: undefined! }), [], 'not the keys of everybody')
  })

  test('forgets why it failed when it works again', async () => {
    const { id } = await create({})
    const failing = await repo.findOrThrow(id)
    failing.markFailing('Revoked')
    await repo.update(failing)
    const stored = await repo.findOrThrow(id)
    assert.deepEqual([stored.status, stored.lastError], ['failing', 'Revoked'])
    stored.markActive()
    await repo.update(stored)
    const { status, lastError, failingSince } = await repo.findOrThrow(id)
    assert.deepEqual([status, lastError, failingSince], ['active', undefined, undefined])
  })
})
