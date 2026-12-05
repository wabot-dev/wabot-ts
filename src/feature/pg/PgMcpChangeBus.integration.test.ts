// Two "instances" (two pools, two buses) sharing one database: a change
// published on either reaches the listeners of both. Needs DATABASE_URL.
import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { Env } from '@/core/env'
import { ShutdownManager } from '@/core/lifecycle'
import { type IMcpChange } from '@/feature/mcp'
import { waitUntil } from '@/testing'
import { Pool } from 'pg'
import { PgMcpChangeBus } from './PgMcpChangeBus'

const url = process.env.DATABASE_URL

describe('PgMcpChangeBus', { skip: !url && 'DATABASE_URL is not set' }, () => {
  let pools: Pool[]
  let a: PgMcpChangeBus
  let b: PgMcpChangeBus

  before(() => {
    pools = [new Pool({ connectionString: url }), new Pool({ connectionString: url })]
    a = new PgMcpChangeBus(pools[0]!, new ShutdownManager(new Env()))
    b = new PgMcpChangeBus(pools[1]!, new ShutdownManager(new Env()))
  })

  after(async () => {
    await a.stop()
    await b.stop()
    await Promise.all(pools.map((pool) => pool.end()))
  })

  function collect(bus: PgMcpChangeBus) {
    const received: IMcpChange[] = []
    return { received, subscribe: () => bus.subscribe((change) => received.push(change)) }
  }

  test('a change published on one instance reaches every instance', async () => {
    const onA = collect(a)
    const onB = collect(b)
    const offA = await onA.subscribe()
    const offB = await onB.subscribe()
    try {
      // subscribe() resolves once LISTEN is active: nothing published after it is lost.
      await a.publish({ type: 'resource-updated', uri: 'shop://orders/1' })
      await b.publish({ type: 'resources-list-changed', server: '/mcp' })
      await waitUntil(async () => onA.received.length === 2 && onB.received.length === 2)
      assert.deepEqual(onB.received, [
        { type: 'resource-updated', uri: 'shop://orders/1' },
        { type: 'resources-list-changed', server: '/mcp' },
      ])
      assert.deepEqual(onA.received, onB.received)
    } finally {
      offA()
      offB()
    }
  })

  test('the LISTEN connection goes back to the pool when the last listener leaves', async () => {
    const off = await collect(a).subscribe()
    assert.equal(pools[0]!.totalCount - pools[0]!.idleCount, 1)
    off()
    await waitUntil(async () => pools[0]!.totalCount - pools[0]!.idleCount === 0)
  })

  test('it listens again after losing its connection', async () => {
    const onB = collect(b)
    const off = await onB.subscribe()
    try {
      const killed = await pools[0]!.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE query LIKE 'LISTEN wabot_mcp_changes%' AND pid <> pg_backend_pid()`,
      )
      assert.equal(killed.rowCount, 1)
      // Retried after ~1s; publish until the new LISTEN picks one up.
      await waitUntil(
        async () => {
          await a.publish({ type: 'resource-updated', uri: 'shop://after-reconnect' })
          return onB.received.some(
            (c) => c.type === 'resource-updated' && c.uri === 'shop://after-reconnect',
          )
        },
        10_000,
        250,
      )
    } finally {
      off()
    }
  })

  test('a change too large for NOTIFY is refused', async () => {
    await assert.rejects(
      a.publish({ type: 'resource-updated', uri: `shop://${'x'.repeat(8000)}` }),
      /too large/,
    )
  })
})
