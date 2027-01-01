// Needs DATABASE_URL.
import '@/addon/chat-bot/pg'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, describe } from 'node:test'

import { container } from '@/core/injection'
import { Chat, ChatRepository, IChatConnection } from '@/feature/chat-bot'
import { PgRepositoryAdapter } from '@/feature/pg'
import { RepositoryAdapterRegistry } from '@/feature/repository'
import { Pool } from 'pg'

const url = process.env.DATABASE_URL

describe('ChatPgQueries', { skip: !url && 'DATABASE_URL is not set' }, () => {
  let pool: Pool
  let repo: ChatRepository

  const plain: IChatConnection = {
    id: randomUUID(),
    channelName: 'TelegramChannel',
    chatType: 'PRIVATE',
  }
  const sales = { ...plain, channelId: 'sales' }
  const support = { ...plain, channelId: 'support' }

  before(() => {
    pool = new Pool({ connectionString: url })
    container.registerInstance(Pool, pool)
    container.resolve(RepositoryAdapterRegistry).setDefault(new PgRepositoryAdapter(pool))
    repo = container.resolve(ChatRepository)
  })
  after(() => pool.end())

  async function create(...connections: IChatConnection[]) {
    const chat = new Chat({ type: 'PRIVATE', connections })
    await repo.create(chat)
    return chat
  }

  test('a connection finds only the chat of its own channelId', async () => {
    const ofSales = await create(sales)

    // Before the plain chat exists: it must not settle for the one of `sales`.
    assert.equal(await repo.findByConnection(plain), null)
    assert.equal(await repo.findByConnection(support), null)
    assert.equal((await repo.findByConnection(sales))?.id, ofSales.id)

    const ofPlain = await create(plain)
    assert.equal((await repo.findByConnection(plain))?.id, ofPlain.id)
    assert.equal((await repo.findByConnection(sales))?.id, ofSales.id)
  })

  test('it finds a chat that has both kinds of connection by either of them', async () => {
    const id = randomUUID()
    const chat = await create({ ...plain, id }, { ...sales, id })

    assert.equal((await repo.findByConnection({ ...plain, id }))?.id, chat.id)
    assert.equal((await repo.findByConnection({ ...sales, id }))?.id, chat.id)
    assert.equal(await repo.findByConnection({ ...support, id }), null)
  })
})
