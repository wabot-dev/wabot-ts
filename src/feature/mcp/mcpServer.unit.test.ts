import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { jwtGuard } from '@/addon/auth'
import { Auth } from '@/core/auth'
import { description } from '@/core/description'
import { container } from '@/core/injection'
import { isNumber, isOptional, isString } from '@/core/validation'
import { tools } from '@/feature/tool'
import { createMcpHarness, McpHarness, McpHarnessError } from '@/testing'
import { mcpServer, McpRequestContext, registerMcpServers } from '.'
import { ExpressProvider } from '@/feature/express'
import { HttpServerProvider } from '@/feature/http'

class AddArgs {
  @isNumber()
  @description('first addend')
  a: number = 0

  @isNumber()
  @description('second addend')
  b: number = 0

  @isString()
  @isOptional()
  @description('optional label for the result')
  label?: string
}

@tools()
class MathTools {
  constructor(private request: McpRequestContext) {}

  @description('Add two numbers')
  add(args: AddArgs) {
    return args.label ? `${args.label}: ${args.a + args.b}` : args.a + args.b
  }

  @description('Return an object')
  stats() {
    return { count: 2, items: ['a', 'b'] }
  }

  @description('Always fails')
  explode() {
    throw new Error('boom')
  }

  @description('Report who is calling')
  whoAmI() {
    return `${this.request.clientInfo?.name} ${this.request.method}`
  }

  @description('Hidden by deny')
  secretTool() {
    return 'nope'
  }
}

@tools()
class AccountTools {
  constructor(private auth: Auth<{ userId: string }>) {}

  @description('Return the authenticated user')
  me() {
    return this.auth.require().userId
  }
}

@mcpServer({
  path: '/mcp',
  name: 'math',
  version: '2.1.0',
  instructions: 'Use add for sums.',
  tools: [MathTools],
  deny: ['secretTool'],
  allowedOrigins: ['https://allowed.example'],
})
class MathMcpServer {}

@mcpServer({ path: '/private-mcp', tools: [AccountTools] })
@jwtGuard()
class PrivateMcpServer {}

let harness: McpHarness

/** Text of the first content block. */
const textOf = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text

before(async () => {
  harness = await createMcpHarness({ servers: [MathMcpServer, PrivateMcpServer], jwt: true })
})

after(async () => {
  await harness.close()
})

describe('server/discover', () => {
  test('advertises versions, capabilities, identity and cache hints', async () => {
    const res = await harness.request('server/discover')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type')?.startsWith('application/json'), true)
    const result = res.body.result
    assert.equal(result.resultType, 'complete')
    assert.deepEqual(result.supportedVersions, ['2026-07-28'])
    assert.deepEqual(result.capabilities, { tools: { listChanged: false } })
    assert.equal(result.instructions, 'Use add for sums.')
    assert.equal(result.ttlMs, 300000)
    assert.equal(result.cacheScope, 'public')
    assert.deepEqual(result._meta['io.modelcontextprotocol/serverInfo'], {
      name: 'math',
      version: '2.1.0',
    })
  })
})

describe('tools/list', () => {
  test('exposes @tools methods as JSON Schema tools, honoring deny', async () => {
    const tools = await harness.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      ['add', 'stats', 'explode', 'whoAmI'],
    )
    const add = tools.find((t) => t.name === 'add')!
    assert.equal(add.description, 'Add two numbers')
    // `a: number = 0`: a field with an initializer may be left out, and says its default.
    assert.equal(add.inputSchema.required, undefined)
    assert.equal((add.inputSchema.properties as any).a.default, 0)
    assert.equal(add.inputSchema.additionalProperties, false)
    assert.equal((add.inputSchema.properties as any).a.type, 'number')
    assert.equal((add.inputSchema.properties as any).label.type, 'string')

    const stats = tools.find((t) => t.name === 'stats')!
    assert.deepEqual(stats.inputSchema, { type: 'object', additionalProperties: false })
  })

  test('rejects a cursor it never issued', async () => {
    const res = await harness.request('tools/list', { cursor: 'abc' })
    assert.equal(res.body.error.code, -32602)
  })
})

describe('tools/call', () => {
  test('returns the tool output as text content', async () => {
    const result = await harness.callTool('add', { a: 2, b: 3 })
    assert.equal(result.resultType, 'complete')
    assert.deepEqual(result.content, [{ type: 'text', text: '5' }])
    assert.equal(result.isError, undefined)
  })

  test('serializes object results as JSON text', async () => {
    const result = await harness.callTool('stats')
    assert.deepEqual(JSON.parse(textOf(result)), { count: 2, items: ['a', 'b'] })
  })

  test('reports invalid arguments as a tool error the model can read', async () => {
    const result = await harness.callTool('add', { a: 'two', b: 3 })
    assert.equal(result.isError, true)
    assert.equal(JSON.parse(textOf(result)).error, 'INVALID_ARGUMENTS')
  })

  test('reports an exception as a tool error, without its internal message', async () => {
    const result = await harness.callTool('explode')
    assert.equal(result.isError, true)
    assert.deepEqual(JSON.parse(textOf(result)), { message: 'Internal error' })
  })

  test('injects the request context into tools', async () => {
    const result = await harness.callTool('whoAmI')
    assert.equal(textOf(result), 'wabot-mcp-harness tools/call')
  })

  test('answers -32602 for unknown and denied tools', async () => {
    for (const name of ['missing', 'secretTool']) {
      await assert.rejects(
        () => harness.callTool(name),
        (err: McpHarnessError) => err.error.code === -32602 && /Unknown tool/.test(err.message),
      )
    }
  })

  test('answers -32602 when arguments are not an object', async () => {
    const res = await harness.request('tools/call', { name: 'add', arguments: [1, 2] })
    assert.equal(res.body.error.code, -32602)
  })
})

describe('protocol validation', () => {
  test('rejects a request without _meta with 400 / -32602', async () => {
    const res = await harness.raw(
      { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} },
      { headers: { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' } },
    )
    assert.equal(res.status, 400)
    assert.equal(res.body.id, 7)
    assert.equal(res.body.error.code, -32602)
  })

  test('rejects an unsupported version with 400 / -32022 listing the supported ones', async () => {
    const res = await harness.request(
      'tools/list',
      {},
      {
        headers: { 'MCP-Protocol-Version': '2099-01-01' },
        meta: { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' },
      },
    )
    assert.equal(res.status, 400)
    assert.equal(res.body.error.code, -32022)
    assert.deepEqual(res.body.error.data, { supported: ['2026-07-28'], requested: '2099-01-01' })
  })

  test('answers a legacy initialize with -32022 so the client learns the version', async () => {
    const res = await harness.raw({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'old', version: '1' },
      },
    })
    assert.equal(res.status, 400)
    assert.equal(res.body.error.code, -32022)
    assert.equal(res.body.error.data.requested, '2025-11-25')
  })

  test('rejects headers that do not mirror the body with 400 / -32020', async () => {
    const cases: Record<string, string>[] = [
      { 'MCP-Protocol-Version': '2025-11-25' },
      { 'Mcp-Method': 'tools/list' },
      { 'Mcp-Name': 'stats' },
    ]
    for (const headers of cases) {
      const res = await harness.request(
        'tools/call',
        { name: 'add', arguments: { a: 1, b: 1 } },
        { headers },
      )
      assert.equal(res.status, 400, JSON.stringify(headers))
      assert.equal(res.body.error.code, -32020, JSON.stringify(headers))
    }
  })

  test('rejects a request whose required headers are missing', async () => {
    const res = await harness.raw({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    })
    assert.equal(res.status, 400)
    assert.equal(res.body.error.code, -32020)
  })

  test('decodes a base64-encoded Mcp-Name', async () => {
    const encoded = `=?base64?${Buffer.from('add').toString('base64')}?=`
    const res = await harness.request(
      'tools/call',
      { name: 'add', arguments: { a: 1, b: 1 } },
      { headers: { 'Mcp-Name': encoded } },
    )
    assert.equal(res.status, 200)
    assert.equal(textOf(res.body.result), '2')
  })

  test('answers unknown and removed methods with 404 / -32601', async () => {
    for (const method of ['ping', 'resources/list', 'logging/setLevel', 'nope']) {
      const res = await harness.request(method)
      assert.equal(res.status, 404, method)
      assert.equal(res.body.error.code, -32601, method)
    }
  })

  test('accepts notifications with 202 and no body', async () => {
    const res = await harness.raw({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 1 },
    })
    assert.equal(res.status, 202)
    assert.equal(res.body, null)
  })

  test('refuses batches and malformed messages with 400 / -32600', async () => {
    const batch = await harness.raw([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }])
    assert.equal(batch.status, 400)
    assert.equal(batch.body.error.code, -32600)

    const noVersion = await harness.raw({ id: 1, method: 'tools/list' })
    assert.equal(noVersion.status, 400)
    assert.equal(noVersion.body.error.code, -32600)
  })

  test('answers invalid JSON with 400 / -32700', async () => {
    const res = await harness.raw('{not json', { headers: { 'Content-Type': 'application/json' } })
    assert.equal(res.status, 400)
    assert.equal(res.body.error.code, -32700)
  })

  test('answers GET and DELETE with 405', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await harness.raw(undefined, { method })
      assert.equal(res.status, 405, method)
      assert.equal(res.headers.get('allow'), 'POST, OPTIONS')
    }
  })
})

describe('origin validation', () => {
  test('forbids a browser origin that is not allowed', async () => {
    const res = await harness.request(
      'tools/list',
      {},
      { headers: { Origin: 'https://evil.example' } },
    )
    assert.equal(res.status, 403)
  })

  test('serves an allowed origin with CORS headers', async () => {
    const res = await harness.request(
      'tools/list',
      {},
      { headers: { Origin: 'https://allowed.example' } },
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://allowed.example')

    const preflight = await harness.raw(undefined, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://allowed.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, mcp-method',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'content-type, mcp-method')
  })
})

describe('guards on the server class', () => {
  test('answers 401 with a Bearer challenge without a token', async () => {
    const res = await harness.request('tools/list', {}, { path: '/private-mcp' })
    assert.equal(res.status, 401)
    assert.equal(res.headers.get('www-authenticate'), 'Bearer')
    assert.equal(res.body.error.code, -32000)
    assert.equal(res.body.error.data.httpStatus, 401)
  })

  test('runs tools with the authenticated user and private cache scope', async () => {
    const client = harness.as({ userId: 'u-42' })
    const discover = await client.discover({ path: '/private-mcp' })
    assert.equal(discover.cacheScope, 'private')
    const result = await client.callTool('me', {}, { path: '/private-mcp' })
    assert.equal(textOf(result), 'u-42')
  })
})

test('refuses two servers on the same path', () => {
  @mcpServer({ path: '/dup' })
  class First {}
  @mcpServer({ path: '/dup' })
  class Second {}

  const expressProvider = new ExpressProvider(new HttpServerProvider())
  assert.throws(
    () => registerMcpServers([First, Second], { baseContainer: container, expressProvider }),
    /both use the path '\/dup'/,
  )
})
