// Needs DATABASE_URL.
import '@/addon/behavior'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, describe } from 'node:test'

import { container } from '@/core/injection'
import {
  Behavior,
  BehaviorRepository,
  BehaviorTest,
  BehaviorTestRepository,
  BehaviorVersion,
  BehaviorVersionRepository,
} from '@/feature/behavior'
import { PgRepositoryAdapter } from '@/feature/pg'
import { RepositoryAdapterRegistry } from '@/feature/repository'
import { Pool } from 'pg'

const url = process.env.DATABASE_URL

describe('BehaviorPgQueries', { skip: !url && 'DATABASE_URL is not set' }, () => {
  let pool: Pool
  let behaviors: BehaviorRepository
  let versions: BehaviorVersionRepository
  let tests: BehaviorTestRepository

  before(() => {
    pool = new Pool({ connectionString: url })
    container.registerInstance(Pool, pool)
    container.resolve(RepositoryAdapterRegistry).setDefault(new PgRepositoryAdapter(pool))
    behaviors = container.resolve(BehaviorRepository)
    versions = container.resolve(BehaviorVersionRepository)
    tests = container.resolve(BehaviorTestRepository)
  })
  after(() => pool.end())

  test('finds the behaviors of a team, and publishes one', async () => {
    const teamId = randomUUID()
    const behavior = new Behavior({ of: 'reception', latestVersion: 1, metadata: { teamId } })
    await behaviors.create(behavior)
    const [found] = await behaviors.findByMetadata({ teamId })
    assert.equal(found.id, behavior.id)
    assert.equal(found.publishedVersion, undefined)
    assert.deepEqual(await behaviors.findByMetadata({ teamId: randomUUID() }), [])
    assert.deepEqual(await behaviors.findByMetadata({ teamId: undefined! }), [])

    const content = { version: 1, values: { name: 'Lola' }, tools: ['a'] }
    found.publish(new BehaviorVersion({ behaviorId: found.id, ...content, cases: [] }))
    await behaviors.update(found)
    assert.deepEqual((await behaviors.findOrThrow(found.id)).published, content)
    await behaviors.delete(found)
  })

  test('finds a version and its last test by number', async () => {
    const behaviorId = randomUUID()
    for (const version of [1, 2, 10]) {
      await versions.create(
        new BehaviorVersion({ behaviorId, version, values: {}, tools: [], cases: [] }),
      )
    }
    assert.equal((await versions.findOneByBehaviorIdAndVersion(behaviorId, 10))?.version, 10)
    assert.equal(await versions.findOneByBehaviorIdAndVersion(behaviorId, 3), null)
    assert.equal((await versions.findByBehaviorId(behaviorId)).length, 3)

    const made: string[] = []
    for (const status of ['failed', 'running'] as const) {
      const item = new BehaviorTest({
        behaviorId,
        version: 10,
        status,
        signature: 'x',
        cases: [{ name: 'a', from: 'app', status: 'running', conversations: [] }],
        usage: [],
        updatedAt: Date.now(),
      })
      await tests.create(item)
      made.push(item.id)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const all = await tests.findByBehaviorIdAndVersionOrderByCreatedAtDesc(behaviorId, 10)
    assert.deepEqual(
      all.map(({ id }) => id),
      [made[1], made[0]],
    )
    const last = await tests.findOneByBehaviorIdAndVersionOrderByCreatedAtDesc(behaviorId, 10)
    assert.equal(last?.id, made[1])
    assert.equal(last?.status, 'running')
    const running = await tests.findByBehaviorIdAndStatus(behaviorId, 'running')
    assert.deepEqual(
      running.map(({ id }) => id),
      [made[1]],
    )

    await tests.deleteByBehaviorId(behaviorId)
    await versions.deleteByBehaviorId(behaviorId)
    assert.deepEqual(await versions.findByBehaviorId(behaviorId), [])
  })
})
