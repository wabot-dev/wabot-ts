// Interoperability: the official TypeScript SDK client (v2, MCP 2026-07-28)
// talks to an @mcpServer mounted by the harness.
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

import { jwtGuard } from '@/addon/auth'
import { Auth } from '@/core/auth'
import { description } from '@/core/description'
import { isBoolean, isNumber, isString } from '@/core/validation'
import { toolOptions, tools } from '@/feature/tool'
import { createMcpHarness, McpHarness } from '@/testing'
import {
  McpNotifier,
  McpSubscriptions,
  mcpCompletion,
  mcpPrompt,
  mcpResource,
  mcpResourceTemplate,
  mcpServer,
  McpRequestContext,
} from '.'

class MultiplyArgs {
  @isNumber()
  @description('first factor')
  a: number = 0

  @isNumber()
  @description('second factor')
  b: number = 0
}

class Product {
  @isNumber()
  @description('product of the factors')
  value: number = 0
}

class SquareUri {
  @isNumber()
  n: number = 0
}

class Confirm {
  @isBoolean()
  @description('Go ahead')
  ok: boolean = false
}

class ExplainArgs {
  @isString()
  @description('topic to explain')
  topic: string = ''
}

@tools()
class CalcTools {
  constructor(
    private auth: Auth<{ userId: string }>,
    private request: McpRequestContext,
  ) {}

  @description('Multiply two numbers')
  multiply(args: MultiplyArgs) {
    return args.a * args.b
  }

  @description('Multiply two numbers, structured')
  @toolOptions({ readOnly: true, returns: Product })
  product(args: MultiplyArgs) {
    return { value: args.a * args.b }
  }

  @description('Count to three, reporting progress')
  async count() {
    for (let i = 1; i <= 3; i++) this.request.progress(i, { total: 3 })
    return 'done'
  }

  @description('Multiply two numbers once the user confirms')
  async confirmedMultiply(args: MultiplyArgs) {
    const answer = await this.request.elicit(Confirm, {
      message: `Multiply ${args.a} by ${args.b}?`,
    })
    return answer.action === 'accept' && answer.content.ok ? args.a * args.b : 'not confirmed'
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
class CalcMcpServer {
  @mcpResource({ uri: 'calc://constants', description: 'Useful constants' })
  constants() {
    return { pi: 3.14159 }
  }

  @mcpResourceTemplate({ uriTemplate: 'calc://square/{n}' })
  square(params: SquareUri) {
    return String(params.n * params.n)
  }

  @mcpPrompt({ description: 'Explain a math topic' })
  explain(args: ExplainArgs) {
    return `Explain ${args.topic} simply`
  }

  @mcpCompletion('explain', 'topic')
  topics(value: string) {
    return ['limits', 'linear algebra', 'logarithms'].filter((t) => t.startsWith(value))
  }
}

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
  configure?: (client: Client) => void,
  capabilities: Record<string, object> = {},
) {
  const client = new Client(
    { name: 'sdk-interop-test', version: '1.0.0' },
    { versionNegotiation: { mode }, capabilities },
  )
  configure?.(client)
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
      ['multiply', 'product', 'count', 'confirmedMultiply', 'whoAmI'],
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

test('the SDK client reads structured output, progress, resources and prompts', async () => {
  const client = await connect('/mcp', { pin: '2026-07-28' })
  try {
    const structured = await client.callTool({ name: 'product', arguments: { a: 3, b: 4 } })
    assert.deepEqual(structured.structuredContent, { value: 12 })

    const progress: number[] = []
    const counted = await client.callTool(
      { name: 'count', arguments: {} },
      { onprogress: (p: { progress: number }) => progress.push(p.progress) },
    )
    assert.deepEqual(counted.content, [{ type: 'text', text: 'done' }])
    assert.deepEqual(progress, [1, 2, 3])

    const { resources } = await client.listResources()
    assert.deepEqual(
      resources.map((r) => r.uri),
      ['calc://constants'],
    )
    const { resourceTemplates } = await client.listResourceTemplates()
    assert.equal(resourceTemplates[0]!.uriTemplate, 'calc://square/{n}')
    const square = await client.readResource({ uri: 'calc://square/9' })
    assert.equal((square.contents[0] as { text: string }).text, '81')
    await assert.rejects(() => client.readResource({ uri: 'calc://nope' }))

    const { prompts } = await client.listPrompts()
    assert.equal(prompts[0]!.name, 'explain')
    const prompt = await client.getPrompt({ name: 'explain', arguments: { topic: 'limits' } })
    assert.deepEqual(prompt.messages, [
      { role: 'user', content: { type: 'text', text: 'Explain limits simply' } },
    ])
  } finally {
    await client.close()
  }
})

test('the SDK client answers an elicitation and retries the call by itself', async () => {
  const messages: string[] = []
  const client = await connect(
    '/mcp',
    { pin: '2026-07-28' },
    {},
    (c) =>
      c.setRequestHandler('elicitation/create', async (request: any) => {
        messages.push(request.params.message)
        return { action: 'accept', content: { ok: true } }
      }),
    { elicitation: { form: {} } },
  )
  try {
    const result = await client.callTool({ name: 'confirmedMultiply', arguments: { a: 6, b: 7 } })
    assert.deepEqual(result.content, [{ type: 'text', text: '42' }])
    assert.deepEqual(messages, ['Multiply 6 by 7?'])
  } finally {
    await client.close()
  }
})

test('the SDK client completes a prompt argument', async () => {
  const client = await connect('/mcp', { pin: '2026-07-28' })
  try {
    assert.deepEqual(client.getServerCapabilities()?.completions, {})
    const { completion } = await client.complete({
      ref: { type: 'ref/prompt', name: 'explain' },
      argument: { name: 'topic', value: 'li' },
    })
    assert.deepEqual(completion.values, ['limits', 'linear algebra'])
  } finally {
    await client.close()
  }
})

test('the SDK client listens for resource updates until the server ends the stream', async () => {
  const client = await connect('/mcp', { pin: '2026-07-28' })
  try {
    const updated: string[] = []
    client.setNotificationHandler('notifications/resources/updated', async (n: any) => {
      updated.push(n.params.uri)
    })
    const subscription = await client.listen({
      resourceSubscriptions: ['calc://constants', 'calc://nope'],
    })
    assert.deepEqual(subscription.honoredFilter, { resourceSubscriptions: ['calc://constants'] })

    await harness.container.resolve(McpNotifier).resourceUpdated('calc://constants')
    const deadline = Date.now() + 2000
    while (updated.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.deepEqual(updated, ['calc://constants'])

    harness.container.resolve(McpSubscriptions).closeAll()
    assert.equal(await subscription.closed, 'graceful')

    const second = await client.listen({ resourceSubscriptions: ['calc://constants'] })
    await second.close()
    assert.equal(await second.closed, 'local')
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
