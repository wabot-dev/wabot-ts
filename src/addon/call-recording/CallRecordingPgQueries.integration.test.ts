// Needs DATABASE_URL.
import '@/addon/call-recording'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, describe } from 'node:test'

import { container } from '@/core/injection'
import { PgRepositoryAdapter } from '@/feature/pg'
import { RepositoryAdapterRegistry } from '@/feature/repository'
import { CallRecording, CallRecordingRepository, ICallRecordingData } from '@/feature/voice-call'
import { Pool } from 'pg'

const url = process.env.DATABASE_URL

describe('CallRecordingPgQueries', { skip: !url && 'DATABASE_URL is not set' }, () => {
  let pool: Pool
  let repo: CallRecordingRepository
  const teamId = randomUUID()

  before(() => {
    pool = new Pool({ connectionString: url })
    container.registerInstance(Pool, pool)
    container.resolve(RepositoryAdapterRegistry).setDefault(new PgRepositoryAdapter(pool))
    repo = container.resolve(CallRecordingRepository)
  })
  after(() => pool.end())

  async function create(data: Partial<ICallRecordingData> = {}) {
    const recording = new CallRecording({
      callId: randomUUID(),
      channelName: 'TwilioVoiceChannel',
      from: '+1',
      to: '+2',
      direction: 'inbound',
      status: 'ready',
      metadata: { teamId },
      ...data,
    })
    await repo.create(recording)
    await new Promise((resolve) => setTimeout(resolve, 5))
    return recording
  }

  test('searches newest first, without the expired ones, and finds those', async () => {
    const channelId = randomUUID()
    const now = new Date()
    const first = await create({ expiresAt: now.getTime() + 60_000 })
    const second = await create({ channelId })
    const expired = await create({ expiresAt: now.getTime() - 60_000 })
    const other = await create({ metadata: { teamId: randomUUID() } })

    const found = async (asked: Partial<Parameters<typeof repo.search>[0]>) =>
      (await repo.search({ limit: 10, now, ...asked })).map(({ id }) => id)
    const metadata = { teamId }
    assert.deepEqual(await found({ metadata }), [second.id, first.id])
    assert.deepEqual(await found({ metadata, limit: 1 }), [second.id])
    assert.deepEqual(await found({ metadata, before: second.createdAt }), [first.id])
    assert.deepEqual(await found({ channelId }), [second.id])
    assert.ok((await found({ limit: 1000 })).includes(other.id))

    const ids = (await repo.findExpired(now, 1000)).map(({ id }) => id)
    assert.ok(ids.includes(expired.id))
    assert.ok(!ids.includes(first.id) && !ids.includes(second.id))
    for (const item of [first, second, expired, other]) await repo.delete(item)
  })
})
