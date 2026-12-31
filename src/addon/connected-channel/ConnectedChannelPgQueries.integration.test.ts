// Needs DATABASE_URL.
import '@/addon/connected-channel'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, describe } from 'node:test'

import { container } from '@/core/injection'
import {
  ConnectedChannel,
  ConnectedChannelRepository,
  IConnectedChannelData,
} from '@/feature/connected-channel'
import { PgRepositoryAdapter } from '@/feature/pg'
import { RepositoryAdapterRegistry } from '@/feature/repository'
import { Pool } from 'pg'

const url = process.env.DATABASE_URL

describe('ConnectedChannelPgQueries', { skip: !url && 'DATABASE_URL is not set' }, () => {
  let pool: Pool
  let repo: ConnectedChannelRepository
  const to = randomUUID()

  before(() => {
    pool = new Pool({ connectionString: url })
    container.registerInstance(Pool, pool)
    container.resolve(RepositoryAdapterRegistry).setDefault(new PgRepositoryAdapter(pool))
    repo = container.resolve(ConnectedChannelRepository)
  })
  after(() => pool.end())

  async function create(data: Partial<IConnectedChannelData> = {}) {
    const channel = new ConnectedChannel({
      to,
      kind: 'telegram',
      name: 'Sales',
      key: randomUUID(),
      externalId: randomUUID(),
      label: '@sales_bot',
      config: { greeting: 'hi' },
      secrets: { botToken: 'sealed' },
      webhookSecret: 'sealed',
      status: 'active',
      receivesAt: 'https://app.test',
      ...data,
    })
    await repo.create(channel)
    return channel
  }

  test('counts by where channels are connected and receive', async () => {
    assert.ok(Array.isArray(await repo.countByOrigin())) // also before there are any
    await create()
    await create()
    await create({ kind: 'kapso', receivesAt: undefined })
    const counts = (await repo.countByOrigin()).filter((item) => item.to === to)
    assert.deepEqual(
      counts.sort((a, b) => a.count - b.count),
      [
        { to, kind: 'kapso', receivesAt: null, count: 1 },
        { to, kind: 'telegram', receivesAt: 'https://app.test', count: 2 },
      ],
    )
  })

  test('finds a channel by its metadata, its key and its account', async () => {
    const team = randomUUID()
    const channel = await create({ metadata: { team, desk: 'north' } })
    await create({ metadata: { team: randomUUID(), desk: 'north' } })

    const ids = (found: ConnectedChannel[]) => found.map(({ id }) => id)
    assert.deepEqual(ids(await repo.findByMetadata({ team })), [channel.id])
    assert.deepEqual(ids(await repo.findByMetadata({ team, desk: 'north' })), [channel.id])
    assert.deepEqual(ids(await repo.findByMetadata({ team, desk: 'south' })), [])
    assert.deepEqual(ids(await repo.findByMetadata({ team: undefined! })), [], 'not everybody')

    assert.equal((await repo.findOneByKey(channel.key))?.id, channel.id)
    assert.equal(
      (await repo.findOneByKindAndExternalId('telegram', channel.externalId))?.id,
      channel.id,
    )
    assert.equal(await repo.findOneByKindAndExternalId('kapso', channel.externalId), null)
    const among = [channel.externalId, randomUUID()]
    assert.deepEqual(ids(await repo.findByKindAndExternalIdIn('telegram', among)), [channel.id])
    assert.deepEqual(await repo.findByKindAndExternalIdIn('telegram', []), [])
  })

  test('forgets why it failed when it works again', async () => {
    const { id } = await create()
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
