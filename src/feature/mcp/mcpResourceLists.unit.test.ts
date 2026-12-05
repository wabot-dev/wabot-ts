import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { jwtGuard } from '@/addon/auth'
import { Auth } from '@/core/auth'
import { Entity, type IEntityData } from '@/core/entity'
import { container } from '@/core/injection'
import { Mapper } from '@/core/mapper'
import { isDate, isString } from '@/core/validation'
import { type IPage, type IPageOptions, query, repository } from '@/feature/repository'
import { createMcpHarness, McpHarness, McpHarnessError, useMemoryRepositories } from '@/testing'
import { mcpResource, mcpResourceList, mcpResourceTemplate, mcpServer } from '.'
import { UriTemplate } from './UriTemplate'

interface IOrderData extends IEntityData {
  customerId: string
  number: string
}

class Order extends Entity<IOrderData> {
  get customerId() {
    return this.data.customerId
  }
  get number() {
    return this.data.number
  }
}

@repository({ table: 'mcp_list_order', constructor: Order })
class OrderRepository {
  declare create: (item: Order) => Promise<void>
  declare find: (id: string) => Promise<Order | null>
  @query() declare findByCustomerId: {
    (customerId: string): Promise<Order[]>
    (customerId: string, options: IPageOptions): Promise<IPage<Order>>
  }
}

/** What clients see of an order: no customerId. */
class OrderDto {
  @isString()
  id: string = ''

  @isString()
  number: string = ''

  @isDate()
  createdAt: Date = new Date(0)
}

class OrderUri {
  @isString()
  id: string = ''
}

const ICON = { src: 'https://shop.test/order.png', mimeType: 'image/png' }

@mcpServer({ name: 'orders' })
@jwtGuard()
class OrdersMcpServer {
  constructor(
    private orders: OrderRepository,
    private auth: Auth<{ userId: string }>,
    private mapper: Mapper,
  ) {}

  @mcpResource({ uri: 'shop://catalog' })
  catalog() {
    return ['tea', 'coffee']
  }

  @mcpResourceTemplate({
    uriTemplate: 'shop://orders/{id}',
    mimeType: 'application/json',
    icons: [ICON],
  })
  async order(params: OrderUri) {
    const order = await this.orders.find(params.id)
    if (order?.customerId !== this.auth.require().userId) return null
    return this.mapper.map(order, OrderDto)
  }

  // A repository page, as is: the entry option names each order.
  @mcpResourceList('order', {
    pageSize: 2,
    ttlMs: 5000,
    entry: (order: Order) => ({ params: { id: order.id }, title: `Order ${order.number}` }),
  })
  myOrders(page: IPageOptions) {
    return this.orders.findByCustomerId(this.auth.require().userId, page)
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://files/{+path}' })
  file(params: { path: string }) {
    return `contents of ${params.path}`
  }

  // A plain array of entries: by params, or by a full URI.
  @mcpResourceList('file')
  files() {
    return [
      { params: { path: 'docs/read me.md' }, name: 'readme' },
      { uri: 'shop://files/notes.txt' },
    ]
  }
}

let harness: McpHarness
const orderIds: Record<string, string[]> = { u1: [], u2: [] }

before(async () => {
  useMemoryRepositories()
  const repo = container.resolve(OrderRepository)
  for (const [customerId, count] of [
    ['u1', 5],
    ['u2', 2],
  ] as const) {
    for (let i = 1; i <= count; i++) {
      const order = new Order({ customerId, number: `${customerId}-${i}` } as IOrderData)
      await repo.create(order)
      orderIds[customerId].push(order.id)
    }
  }
  harness = await createMcpHarness({ servers: [OrdersMcpServer], jwt: true })
})

after(() => harness.close())

describe('@mcpResourceList', () => {
  test('resources/list holds the fixed resources and every listed one', async () => {
    const resources = await harness.as({ userId: 'u1' }).listResources()
    const uris = resources.map((r) => r.uri)
    // Orders come in repository order (newest first, ties broken by id).
    assert.equal(uris[0], 'shop://catalog')
    assert.deepEqual(uris.slice(1, 6).sort(), orderIds.u1.map((id) => `shop://orders/${id}`).sort())
    assert.deepEqual(uris.slice(6), ['shop://files/docs/read%20me.md', 'shop://files/notes.txt'])

    const fifth = resources.find((r) => r.title === 'Order u1-5')
    assert.deepEqual(fifth, {
      uri: `shop://orders/${orderIds.u1[4]}`,
      name: `shop://orders/${orderIds.u1[4]}`,
      title: 'Order u1-5',
      mimeType: 'application/json',
      icons: [ICON],
    })
    assert.equal(resources.at(-2)!.name, 'readme')
  })

  test('each caller lists only what the method returns for them', async () => {
    const resources = await harness.as({ userId: 'u2' }).listResources()
    assert.equal(resources.filter((r) => r.uri.startsWith('shop://orders/')).length, 2)
  })

  test('pages follow the lists: fixed + first page, the rest, then the next list', async () => {
    const client = harness.as({ userId: 'u1' })
    const pages = []
    let cursor: string | undefined
    do {
      const page = await client.listResourcesPage(cursor)
      pages.push(page)
      cursor = page.nextCursor
    } while (cursor !== undefined)

    assert.deepEqual(
      pages.map((p) => p.resources.length),
      [3, 2, 1, 2],
    )
    // The shortest TTL of what the page holds; guarded, so private.
    assert.deepEqual(
      pages.map((p) => p.ttlMs),
      [5000, 5000, 5000, 0],
    )
    assert.ok(pages.every((p) => p.cacheScope === 'private'))
  })

  test('a listed resource is readable, as the DTO its method maps to', async () => {
    const id = orderIds.u1[0]
    const result = await harness.as({ userId: 'u1' }).readResource(`shop://orders/${id}`)
    const order = JSON.parse((result.contents[0] as { text: string }).text)
    assert.equal(order.id, id)
    assert.equal(order.number, 'u1-1')
    assert.equal(order.createdAt, new Date(order.createdAt).toISOString())
    assert.equal(order.customerId, undefined)

    const file = await harness.as({ userId: 'u1' }).readResource('shop://files/docs/read%20me.md')
    assert.equal((file.contents[0] as { text: string }).text, 'contents of docs/read me.md')
  })

  test('another caller cannot read it', async () => {
    await assert.rejects(
      harness.as({ userId: 'u2' }).readResource(`shop://orders/${orderIds.u1[0]}`),
      (err: McpHarnessError) => err.error.code === -32602,
    )
  })

  test('a cursor that is not ours is invalid params', async () => {
    const client = harness.as({ userId: 'u1' })
    for (const cursor of ['garbage', Buffer.from('{"l":"nope"}').toString('base64url')]) {
      await assert.rejects(
        client.listResourcesPage(cursor),
        (err: McpHarnessError) => err.error.code === -32602,
      )
    }
  })
})

describe('@mcpResourceList validation', () => {
  test('naming a method that is not a template fails at startup', async () => {
    @mcpServer({ path: '/bad-list' })
    class BadList {
      @mcpResourceList('missing')
      list() {
        return []
      }
    }
    await assert.rejects(
      createMcpHarness({ servers: [BadList] }),
      /@mcpResourceList\('missing'\) names no @mcpResourceTemplate/,
    )
  })

  test('an item outside the template is an internal error', async () => {
    @mcpServer({ path: '/stray' })
    class Stray {
      @mcpResourceTemplate({ uriTemplate: 'x://items/{id}' })
      item() {
        return 'item'
      }

      @mcpResourceList('item')
      items() {
        return [{ uri: 'x://elsewhere/1' }]
      }
    }
    const stray = await createMcpHarness({ servers: [Stray] })
    try {
      await assert.rejects(
        stray.listResources({ path: '/stray' }),
        (err: McpHarnessError) => err.error.code === -32603,
      )
    } finally {
      await stray.close()
    }
  })
})

test('UriTemplate.expand encodes {var} as one segment and keeps / in {+var}', () => {
  const template = new UriTemplate('x://{kind}/{+path}')
  const uri = template.expand({ kind: 'a/b', path: 'docs/read me.md' })
  assert.equal(uri, 'x://a%2Fb/docs/read%20me.md')
  assert.deepEqual(template.match(uri), { kind: 'a/b', path: 'docs/read me.md' })
  assert.throws(() => template.expand({ kind: 'a' }), /needs a value for 'path'/)
})
