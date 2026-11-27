// Interoperability: the official TypeScript SDK client (v2, MCP 2026-07-28)
// talks to an @mcpServer mounted by the harness.
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

import { jwtGuard } from '@/addon/auth'
import { Auth } from '@/core/auth'
import { description } from '@/core/description'
import { isNumber } from '@/core/validation'
import { tools } from '@/feature/tool'
import { createMcpHarness, McpHarness } from '@/testing'
import { mcpServer } from '.'

class MultiplyArgs {
  @isNumber()
  @description('first factor')
  a: number = 0

  @isNumber()
  @description('second factor')
  b: number = 0
}

@tools()
class CalcTools {
  constructor(private auth: Auth<{ userId: string }>) {}

  @description('Multiply two numbers')
  multiply(args: MultiplyArgs) {
    return args.a * args.b
  }

  @description('Return the caller')
  whoAmI() {
    return this.auth.isAssigned() ? this.auth.require().userId : 'anonymous'
  }
}

@mcpServer({
  path: '/mcp',
  name: 'calc',
  version: '1.2.3',
  instructions: 'Math helpers.',
  tools: [CalcTools],
})
class CalcMcpServer {}

@mcpServer({ path: '/secure-mcp', name: 'secure-calc', tools: [CalcTools] })
@jwtGuard()
class SecureCalcMcpServer {}

let harness: McpHarness

before(async () => {
  harness = await createMcpHarness({ servers: [CalcMcpServer, SecureCalcMcpServer], jwt: true })
})

after(async () => {
  await harness.close()
})

async function connect(
  path: string,
  mode: 'auto' | { pin: string },
  headers: Record<string, string> = {},
) {
  const client = new Client(
    { name: 'sdk-interop-test', version: '1.0.0' },
    { versionNegotiation: { mode } },
  )
  const transport = new StreamableHTTPClientTransport(new URL(path, harness.url), {
    requestInit: { headers },
  })
  await client.connect(transport)
  return client
}

test('the SDK client pinned to 2026-07-28 connects, lists and calls tools', async () => {
  const client = await connect('/mcp', { pin: '2026-07-28' })
  try {
    assert.equal(client.getProtocolEra(), 'modern')
    assert.deepEqual(client.getServerVersion(), { name: 'calc', version: '1.2.3' })
    assert.equal(client.getInstructions(), 'Math helpers.')

    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      ['multiply', 'whoAmI'],
    )

    const result = await client.callTool({ name: 'multiply', arguments: { a: 6, b: 7 } })
    assert.equal(result.isError, undefined)
    assert.deepEqual(result.content, [{ type: 'text', text: '42' }])

    const invalid = await client.callTool({ name: 'multiply', arguments: { a: 'six', b: 7 } })
    assert.equal(invalid.isError, true)

    await assert.rejects(() => client.callTool({ name: 'nope', arguments: {} }))
  } finally {
    await client.close()
  }
})

test('the SDK client in auto mode settles on the modern era', async () => {
  const client = await connect('/mcp', 'auto')
  try {
    assert.equal(client.getProtocolEra(), 'modern')
  } finally {
    await client.close()
  }
})

test('the SDK client reaches a guarded server with a bearer token', async () => {
  await assert.rejects(() => connect('/secure-mcp', { pin: '2026-07-28' }))

  const token = harness.jwt!.sign({ userId: 'u-7' })
  const client = await connect(
    '/secure-mcp',
    { pin: '2026-07-28' },
    { Authorization: `Bearer ${token}` },
  )
  try {
    const result = await client.callTool({ name: 'whoAmI', arguments: {} })
    assert.deepEqual(result.content, [{ type: 'text', text: 'u-7' }])
  } finally {
    await client.close()
  }
})
