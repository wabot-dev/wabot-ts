import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { jwtGuard } from '@/addon/auth'
import { Auth } from '@/core/auth'
import { isString } from '@/core/validation'
import {
  createMcpHarness,
  McpHarness,
  McpHarnessError,
  type McpTestClient,
  waitUntil,
} from '@/testing'
import {
  McpChangeBus,
  McpNotifier,
  mcpPrompt,
  mcpResource,
  mcpResourceList,
  mcpResourceTemplate,
  mcpServer,
  McpSubscriptions,
} from '.'

class OrderUri {
  @isString()
  id: string = ''
}

const ORDERS: Record<string, string[]> = { u1: ['A-1', 'A-2'], u2: ['B-1'] }

@mcpServer({ name: 'shop' })
@jwtGuard()
class ShopMcpServer {
  constructor(private auth: Auth<{ userId: string }>) {}

  @mcpResource({ uri: 'shop://catalog' })
  catalog() {
    return 'tea, coffee'
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://orders/{id}' })
  order(params: OrderUri) {
    return ORDERS[this.auth.require().userId]?.includes(params.id) ? `order ${params.id}` : null
  }

  @mcpResourceList('order')
  orders() {
    return (ORDERS[this.auth.require().userId] ?? []).map((id) => ({ params: { id } }))
  }
}

@mcpServer({ path: '/docs', name: 'docs' })
class DocsMcpServer {
  @mcpResource({ uri: 'docs://readme' })
  readme() {
    return 'read me'
  }
}

@mcpServer({ path: '/prompts', name: 'prompts' })
class PromptsMcpServer {
  @mcpPrompt()
  hello() {
    return 'Hello'
  }
}

let harness: McpHarness
let u1: McpTestClient
let notifier: McpNotifier

const quiet = () => new Promise((resolve) => setTimeout(resolve, 80))

before(async () => {
  harness = await createMcpHarness({
    servers: [ShopMcpServer, DocsMcpServer, PromptsMcpServer],
    jwt: true,
  })
  u1 = harness.as({ userId: 'u1' })
  notifier = harness.container.resolve(McpNotifier)
})

after(() => harness.close())

describe('subscriptions/listen', () => {
  test('servers declare resource subscriptions, and list changes when lists exist', async () => {
    assert.deepEqual((await u1.discover()).capabilities.resources, {
      subscribe: true,
      listChanged: true,
    })
    assert.deepEqual((await harness.discover({ path: '/docs' })).capabilities.resources, {
      subscribe: true,
    })
  })

  test('the acknowledgment holds what the server honors: readable URIs only', async () => {
    const subscription = await u1.listen(
      {
        toolsListChanged: true,
        promptsListChanged: true,
        resourcesListChanged: true,
        resourceSubscriptions: [
          'shop://orders/A-1',
          'shop://orders/B-1', // another user's order
          'shop://nope',
          'shop://catalog',
          'shop://orders/A-1',
        ],
      },
      { id: 'listen-1' },
    )
    try {
      assert.equal(subscription.id, 'listen-1')
      assert.deepEqual(subscription.acknowledged, {
        resourcesListChanged: true,
        resourceSubscriptions: ['shop://orders/A-1', 'shop://catalog'],
      })
    } finally {
      await subscription.close()
    }
  })

  test('a watched resource that changes is notified, others are not', async () => {
    const subscription = await u1.listen({ resourceSubscriptions: ['shop://orders/A-1'] })
    try {
      await notifier.resourceUpdated('shop://orders/B-1')
      await notifier.resourceUpdated('shop://orders/A-1')
      const updated = await subscription.next('notifications/resources/updated')
      assert.deepEqual(updated.params, {
        _meta: { 'io.modelcontextprotocol/subscriptionId': subscription.id },
        uri: 'shop://orders/A-1',
      })
      await quiet()
      assert.equal(subscription.notifications.length, 1)
    } finally {
      await subscription.close()
    }
  })

  test('list changes reach the server they name, or every server', async () => {
    const shop = await u1.listen({ resourcesListChanged: true })
    const docs = await harness.listen({ resourcesListChanged: true }, { path: '/docs' })
    try {
      // The docs server has no dynamic lists: it does not acknowledge list changes.
      assert.deepEqual(docs.acknowledged, {})

      await notifier.resourcesListChanged(DocsMcpServer)
      await quiet()
      assert.equal(shop.notifications.length, 0)

      await notifier.resourcesListChanged(ShopMcpServer)
      await notifier.resourcesListChanged()
      assert.equal((await shop.next()).method, 'notifications/resources/list_changed')
      assert.deepEqual((await shop.next()).params, {
        _meta: { 'io.modelcontextprotocol/subscriptionId': shop.id },
      })
      assert.equal(docs.notifications.length, 0)
    } finally {
      await shop.close()
      await docs.close()
    }
  })

  test('concurrent subscriptions are told apart by their id', async () => {
    const first = await u1.listen({ resourceSubscriptions: ['shop://catalog'] })
    const second = await u1.listen({ resourceSubscriptions: ['shop://catalog'] })
    try {
      await notifier.resourceUpdated('shop://catalog')
      const ids = [await first.next(), await second.next()].map(
        (n) => n.params._meta['io.modelcontextprotocol/subscriptionId'],
      )
      assert.deepEqual(ids, [first.id, second.id])
      assert.notEqual(first.id, second.id)
    } finally {
      await first.close()
      await second.close()
    }
  })

  test('closing the stream ends the subscription on the server', async () => {
    const bus = harness.container.resolve(McpChangeBus)
    const streams = harness.container.resolve(McpSubscriptions)
    // Streams the earlier tests closed finish on the server shortly after.
    await waitUntil(async () => bus.listenerCount === 0 && streams.size === 0)

    const subscription = await u1.listen({ resourceSubscriptions: ['shop://catalog'] })
    assert.equal(bus.listenerCount, 1)
    assert.equal(streams.size, 1)

    await subscription.close()
    await waitUntil(async () => bus.listenerCount === 0 && streams.size === 0)
  })

  test('a shutdown ends every stream with the completion result', async () => {
    const subscription = await u1.listen({ resourceSubscriptions: ['shop://catalog'] })
    harness.container.resolve(McpSubscriptions).closeAll()
    const final = await subscription.ended
    assert.equal(final.id, subscription.id)
    assert.equal(final.result.resultType, 'complete')
    assert.equal(final.result._meta['io.modelcontextprotocol/subscriptionId'], subscription.id)
    assert.equal(final.result._meta['io.modelcontextprotocol/serverInfo'].name, 'shop')
  })

  test('idle streams send keep-alive comments', async () => {
    process.env.MCP_KEEPALIVE_SECONDS = '0.03'
    try {
      const subscription = await u1.listen({ resourceSubscriptions: ['shop://catalog'] })
      await quiet()
      assert.ok(subscription.keepAlives >= 2, `got ${subscription.keepAlives} keep-alives`)
      assert.equal(subscription.notifications.length, 0)
      await subscription.close()
    } finally {
      delete process.env.MCP_KEEPALIVE_SECONDS
    }
  })

  test('a server without resources acknowledges nothing', async () => {
    const subscription = await harness.listen(
      { resourcesListChanged: true, resourceSubscriptions: ['x://y'] },
      { path: '/prompts' },
    )
    assert.deepEqual(subscription.acknowledged, {})
    await subscription.close()
  })

  test('the stream sits behind the server guards', async () => {
    await assert.rejects(
      harness.listen({ resourceSubscriptions: ['shop://catalog'] }),
      (err: McpHarnessError) => err.status === 401,
    )
  })

  test('a malformed filter is invalid params', async () => {
    const filters: unknown[] = [
      undefined,
      'all',
      { resourceSubscriptions: 'shop://catalog' },
      { resourceSubscriptions: [1] },
      { resourceSubscriptions: Array.from({ length: 101 }, (_, i) => `shop://orders/${i}`) },
      { resourcesListChanged: 'yes' },
    ]
    for (const notifications of filters) {
      await assert.rejects(
        u1.listen(notifications as any),
        (err: McpHarnessError) => err.error.code === -32602,
        JSON.stringify(notifications),
      )
    }
  })
})
