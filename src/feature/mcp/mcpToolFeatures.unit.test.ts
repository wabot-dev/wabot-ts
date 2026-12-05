import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { description } from '@/core/description'
import { Logger } from '@/core/logger'
import { isArray, isNumber, isString } from '@/core/validation'
import { toolOptions, tools, withNote } from '@/feature/tool'
import { createMcpHarness, McpHarness, waitUntil } from '@/testing'
import { mcpServer, McpContent, McpRequestContext, MCP_PROTOCOL_VERSION } from '.'

class OrderView {
  @isString()
  @description('Order id')
  id!: string

  @isNumber()
  @description('Total in cents')
  total!: number

  @isArray()
  @description('Line item names')
  items!: string[]
}

class FindOrderArgs {
  @isString()
  @description('Order id')
  id!: string
}

const events: string[] = []

@tools()
class ShopTools {
  constructor(private request: McpRequestContext) {}

  @description('Find an order')
  @toolOptions({ title: 'Find order', readOnly: true, openWorld: false, returns: OrderView })
  findOrder(args: FindOrderArgs) {
    return { id: args.id, total: 1250, items: ['tea'] }
  }

  @description('Find an order but return garbage')
  @toolOptions({ returns: OrderView })
  brokenOrder() {
    return { id: 7 }
  }

  @description('Find an order from a richer record')
  @toolOptions({ returns: OrderView })
  orderRecord() {
    return { id: 'R-1', total: 10, items: [], customerEmail: 'ana@shop.test', notes: 'vip' }
  }

  @description('Show an order the person is looking at')
  @toolOptions({ returns: OrderView })
  showOrder(args: FindOrderArgs) {
    return withNote(
      { id: args.id, total: 99, items: [], internal: 'x' },
      'The person already sees this order: do not repeat it.',
    )
  }

  @description('A note on garbage')
  @toolOptions({ returns: OrderView })
  brokenNote() {
    return withNote({ id: 7 }, 'never read')
  }

  @description('List orders')
  @toolOptions({ returns: [OrderView] })
  listOrders() {
    return [
      { id: 'a', total: 1, items: [] },
      { id: 'b', total: 2, items: ['x'] },
    ]
  }

  @description('Delete everything')
  @toolOptions({ destructive: true, idempotent: true })
  purge() {
    return 'purged'
  }

  @description('Return a chart')
  chart() {
    return McpContent.of(
      'Sales chart:',
      McpContent.image(Buffer.from([1, 2, 3]), 'image/png'),
      McpContent.resourceLink({ uri: 'shop://orders/a', name: 'order-a' }),
    )
  }

  @description('Slow job reporting progress')
  async slowJob() {
    this.request.progress(1, { total: 3, message: 'one' })
    this.request.progress(1) // not increasing: dropped
    this.request.progress(2, { total: 3 })
    this.request.progress(3, { total: 3, message: 'done' })
    return 'finished'
  }

  @description('Waits until cancelled')
  async waitForCancel() {
    events.push('started')
    await new Promise<void>((resolve) =>
      this.request.signal.addEventListener('abort', () => resolve()),
    )
    events.push('cancelled')
    return 'never read'
  }
}

@mcpServer({ tools: [ShopTools] })
class ShopMcpServer {}

let harness: McpHarness

before(async () => {
  harness = await createMcpHarness({ servers: [ShopMcpServer] })
})

after(async () => {
  await harness.close()
})

test('one debug line per request: what, which client, how long, how it ended', async () => {
  const lines: string[] = []
  const write = process.stdout.write
  Logger.configure({ format: 'json', level: 'debug' })
  ;(process.stdout as any).write = (chunk: unknown) => {
    lines.push(String(chunk))
    return true
  }
  try {
    await harness.callTool('findOrder', { id: 'A-1' })
    await harness.callTool('brokenOrder')
  } finally {
    ;(process.stdout as any).write = write
    Logger.configure({ format: null, level: null })
  }
  const requests = lines
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
    .filter((record) => record.logger === 'wabot:mcp' && record.method === 'tools/call')
  assert.deepEqual(
    requests.map((r) => [r.message.replace(/\d+ms$/, 'Nms'), r.target, r.client, r.outcome]),
    [
      ['tools/call findOrder → ok Nms', 'findOrder', 'wabot-mcp-harness 1.0.0', 'ok'],
      [
        'tools/call brokenOrder → tool error Nms',
        'brokenOrder',
        'wabot-mcp-harness 1.0.0',
        'tool error',
      ],
    ],
  )
  assert.equal(typeof requests[0].durationMs, 'number')
})

describe('tool options', () => {
  test('advertise title, annotations and an output schema', async () => {
    const tools = await harness.listTools()
    const find = tools.find((t) => t.name === 'findOrder')!
    assert.equal(find.title, 'Find order')
    assert.deepEqual(find.annotations, { readOnlyHint: true, openWorldHint: false })
    assert.equal(find.outputSchema!.type, 'object')
    assert.deepEqual(find.outputSchema!.required, ['id', 'total', 'items'])

    const purge = tools.find((t) => t.name === 'purge')!
    assert.deepEqual(purge.annotations, { destructiveHint: true, idempotentHint: true })

    const list = tools.find((t) => t.name === 'listOrders')!
    assert.equal(list.outputSchema!.type, 'array')
  })

  test('send only the declared fields, as the outputSchema promises', async () => {
    const result = await harness.callTool('orderRecord')
    assert.deepEqual(result.structuredContent, { id: 'R-1', total: 10, items: [] })
    assert.deepEqual(JSON.parse((result.content[0] as any).text), result.structuredContent)
  })

  test('return structuredContent plus its JSON as text', async () => {
    const result = await harness.callTool('findOrder', { id: 'A-1' })
    assert.deepEqual(result.structuredContent, { id: 'A-1', total: 1250, items: ['tea'] })
    assert.deepEqual(JSON.parse((result.content[0] as any).text), result.structuredContent)

    const list = await harness.callTool('listOrders')
    assert.equal((list.structuredContent as unknown[]).length, 2)
  })

  test('a note from withNote follows the result, in its own block', async () => {
    const result = await harness.callTool('showOrder', { id: 'A-2' })
    assert.deepEqual(result.structuredContent, { id: 'A-2', total: 99, items: [] })
    assert.equal(result.content.length, 2)
    assert.deepEqual(JSON.parse((result.content[0] as any).text), result.structuredContent)
    assert.deepEqual(result.content[1], {
      type: 'text',
      text: 'The person already sees this order: do not repeat it.',
    })

    const broken = await harness.callTool('brokenNote')
    assert.equal(broken.isError, true)
    assert.equal(broken.content.length, 1, 'a failed call has no note')
  })

  test('report output that breaks the declared model as a tool error', async () => {
    const result = await harness.callTool('brokenOrder')
    assert.equal(result.isError, true)
    assert.equal(result.structuredContent, undefined)
    assert.equal(JSON.parse((result.content[0] as any).text).error, 'INVALID_TOOL_OUTPUT')
  })
})

test('McpContent returns image and resource link blocks', async () => {
  const result = await harness.callTool('chart')
  assert.deepEqual(result.content, [
    { type: 'text', text: 'Sales chart:' },
    { type: 'image', data: Buffer.from([1, 2, 3]).toString('base64'), mimeType: 'image/png' },
    { type: 'resource_link', uri: 'shop://orders/a', name: 'order-a' },
  ])
})

describe('progress', () => {
  test('streams increasing progress notifications over SSE before the result', async () => {
    const res = await harness.request(
      'tools/call',
      { name: 'slowJob', arguments: {} },
      { meta: { progressToken: 'job-1' } },
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'text/event-stream')
    assert.equal(res.headers.get('x-accel-buffering'), 'no')
    assert.deepEqual(
      res.notifications.map((n) => n.params),
      [
        { progressToken: 'job-1', progress: 1, total: 3, message: 'one' },
        { progressToken: 'job-1', progress: 2, total: 3 },
        { progressToken: 'job-1', progress: 3, total: 3, message: 'done' },
      ],
    )
    assert.equal(res.body.result.content[0].text, 'finished')
  })

  test('answers plain JSON when the client did not ask for progress', async () => {
    const res = await harness.request('tools/call', { name: 'slowJob', arguments: {} })
    assert.equal(res.headers.get('content-type')?.startsWith('application/json'), true)
    assert.equal(res.body.result.content[0].text, 'finished')
  })
})

test('closing the connection cancels the request', async () => {
  const controller = new AbortController()
  const pending = fetch(new URL('/mcp', harness.url), {
    method: 'POST',
    signal: controller.signal,
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      'Mcp-Method': 'tools/call',
      'Mcp-Name': 'waitForCancel',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'waitForCancel',
        arguments: {},
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  }).catch((err) => err)

  await waitUntil(async () => events.includes('started'), 2000, 10)
  controller.abort()
  await pending
  await waitUntil(async () => events.includes('cancelled'), 2000, 10)
})
