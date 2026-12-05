import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { description } from '@/core/description'
import { CustomError } from '@/core/error'
import { isNumber, isOptional, isString, min } from '@/core/validation'
import { createMcpHarness, McpHarness, McpHarnessError } from '@/testing'
import {
  mcpPrompt,
  mcpResource,
  mcpResourceTemplate,
  mcpServer,
  McpContent,
  McpRequestContext,
  McpResourceContents,
  UriTemplate,
} from '.'

class OrderUri {
  @isNumber()
  @min(1)
  id!: number
}

class FileUri {
  @isString()
  path!: string
}

class ReplyArgs {
  @isString()
  @description('Message from the customer')
  message!: string

  @isString()
  @isOptional()
  @description('Tone of the reply')
  tone?: string
}

class CountArgs {
  @isNumber()
  @description('How many ideas')
  count!: number
}

const ORDERS: Record<number, { id: number; total: number }> = { 1: { id: 1, total: 1250 } }

@mcpServer({ path: '/shop' })
class ShopMcpServer {
  constructor(private request: McpRequestContext) {}

  @mcpResource({ uri: 'shop://readme', description: 'About the shop', ttlMs: 60_000 })
  readme() {
    return 'Welcome to the shop'
  }

  @mcpResource({ uri: 'shop://catalog', title: 'Catalog' })
  catalog() {
    return [{ sku: 'tea', price: 300 }]
  }

  @mcpResource({ uri: 'shop://logo.png', mimeType: 'image/png' })
  logo() {
    return new Uint8Array([137, 80, 78, 71])
  }

  @mcpResource({ uri: 'shop://bundle' })
  bundle() {
    return McpResourceContents.of(
      McpResourceContents.text('# Docs', {
        uri: 'shop://bundle/README.md',
        mimeType: 'text/markdown',
      }),
      McpResourceContents.blob(new Uint8Array([1]), { uri: 'shop://bundle/a.bin' }),
    )
  }

  @mcpResource({ uri: 'shop://who' })
  who() {
    return `method=${this.request.method}`
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://orders/{id}', description: 'One order' })
  order(params: OrderUri) {
    return ORDERS[params.id] ?? null
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://files/{+path}', mimeType: 'text/plain' })
  file(params: FileUri) {
    if (params.path.includes('..')) {
      throw new CustomError({ httpCode: 403, message: 'Path escapes the root' })
    }
    return `contents of ${params.path}`
  }

  @mcpPrompt({ title: 'Reply', description: 'Draft a reply to a customer' })
  reply(args: ReplyArgs) {
    return `Draft a ${args.tone ?? 'friendly'} reply to: ${args.message}`
  }

  @mcpPrompt({ name: 'brainstorm' })
  ideas(args: CountArgs) {
    return [
      { role: 'user', content: `Give me ${args.count} ideas` },
      { role: 'assistant', content: McpContent.text('Sure, here they are:') },
    ]
  }

  @mcpPrompt()
  broken() {
    return 42
  }
}

let harness: McpHarness

before(async () => {
  harness = await createMcpHarness({ servers: [ShopMcpServer] })
})

after(async () => {
  await harness.close()
})

const opts = { path: '/shop' }

async function expectError(promise: Promise<unknown>): Promise<McpHarnessError> {
  const err = await promise.then(
    () => assert.fail('expected an MCP error'),
    (e) => e,
  )
  assert.ok(err instanceof McpHarnessError, String(err))
  return err
}

test('discover advertises resources and prompts, and no tools', async () => {
  const result = await harness.discover(opts)
  assert.deepEqual(result.capabilities, {
    resources: { subscribe: true },
    prompts: { listChanged: false },
  })
  const res = await harness.request('tools/list', {}, opts)
  assert.equal(res.body.error.code, -32601)
})

describe('resources', () => {
  test('list fixed resources with defaults filled in', async () => {
    const resources = await harness.listResources(opts)
    assert.deepEqual(
      resources.map((r) => r.uri),
      ['shop://readme', 'shop://catalog', 'shop://logo.png', 'shop://bundle', 'shop://who'],
    )
    assert.deepEqual(resources[0], {
      uri: 'shop://readme',
      name: 'readme',
      description: 'About the shop',
    })
    assert.equal(resources[1]!.title, 'Catalog')
  })

  test('list templates', async () => {
    const templates = await harness.listResourceTemplates(opts)
    assert.deepEqual(templates, [
      { uriTemplate: 'shop://orders/{id}', name: 'order', description: 'One order' },
      { uriTemplate: 'shop://files/{+path}', name: 'file', mimeType: 'text/plain' },
    ])
  })

  test('read text, JSON and binary contents with cache hints', async () => {
    const readme = await harness.readResource('shop://readme', opts)
    assert.deepEqual(readme.contents, [
      { uri: 'shop://readme', mimeType: 'text/plain', text: 'Welcome to the shop' },
    ])
    assert.equal(readme.ttlMs, 60_000)
    assert.equal(readme.cacheScope, 'public')

    const catalog = await harness.readResource('shop://catalog', opts)
    assert.equal(catalog.contents[0]!.mimeType, 'application/json')
    assert.deepEqual(JSON.parse((catalog.contents[0] as any).text), [{ sku: 'tea', price: 300 }])
    assert.equal(catalog.ttlMs, 0)

    const logo = await harness.readResource('shop://logo.png', opts)
    assert.deepEqual(logo.contents, [
      { uri: 'shop://logo.png', mimeType: 'image/png', blob: 'iVBORw==' },
    ])
  })

  test('read several contents at once', async () => {
    const bundle = await harness.readResource('shop://bundle', opts)
    assert.deepEqual(bundle.contents, [
      { uri: 'shop://bundle/README.md', mimeType: 'text/markdown', text: '# Docs' },
      { uri: 'shop://bundle/a.bin', blob: 'AQ==' },
    ])
  })

  test('resource methods run on a per-request instance with the request context', async () => {
    const who = await harness.readResource('shop://who', opts)
    assert.equal((who.contents[0] as any).text, 'method=resources/read')
  })

  test('templates coerce and validate their variables', async () => {
    const order = await harness.readResource('shop://orders/1', opts)
    assert.deepEqual(JSON.parse((order.contents[0] as any).text), { id: 1, total: 1250 })

    const file = await harness.readResource('shop://files/docs/a%20b.txt', opts)
    assert.equal((file.contents[0] as any).text, 'contents of docs/a b.txt')
  })

  test('a missing resource answers -32602 with its uri', async () => {
    for (const uri of ['shop://nope', 'shop://orders/2', 'shop://orders/0', 'shop://orders/x']) {
      const err = await expectError(harness.readResource(uri, opts))
      assert.equal(err.error.code, -32602, uri)
      assert.equal(err.error.message, 'Resource not found')
      assert.equal((err.error.data as any).uri, uri)
    }
  })

  test('a 4xx CustomError from the method answers -32602', async () => {
    const err = await expectError(harness.readResource('shop://files/../secret', opts))
    assert.equal(err.error.code, -32602)
    assert.equal(err.error.message, 'Path escapes the root')
  })

  test('the Mcp-Name header must mirror the uri', async () => {
    const res = await harness.request(
      'resources/read',
      { uri: 'shop://readme' },
      { ...opts, headers: { 'Mcp-Name': 'shop://catalog' } },
    )
    assert.equal(res.status, 400)
    assert.equal(res.body.error.code, -32020)
  })
})

describe('prompts', () => {
  test('list prompts with arguments from the model', async () => {
    const prompts = await harness.listPrompts(opts)
    assert.deepEqual(prompts[0], {
      name: 'reply',
      title: 'Reply',
      description: 'Draft a reply to a customer',
      arguments: [
        { name: 'message', description: 'Message from the customer', required: true },
        { name: 'tone', description: 'Tone of the reply', required: false },
      ],
    })
    assert.deepEqual(
      prompts.map((p) => p.name),
      ['reply', 'brainstorm', 'broken'],
    )
  })

  test('get a prompt returned as a string', async () => {
    const result = await harness.getPrompt('reply', { message: 'where is my order?' }, opts)
    assert.equal(result.description, 'Draft a reply to a customer')
    assert.deepEqual(result.messages, [
      {
        role: 'user',
        content: { type: 'text', text: 'Draft a friendly reply to: where is my order?' },
      },
    ])
    assert.equal((result as any).ttlMs, undefined)
  })

  test('get a prompt returned as messages, with arguments coerced', async () => {
    const result = await harness.getPrompt('brainstorm', { count: '3' }, opts)
    assert.deepEqual(result.messages, [
      { role: 'user', content: { type: 'text', text: 'Give me 3 ideas' } },
      { role: 'assistant', content: { type: 'text', text: 'Sure, here they are:' } },
    ])
  })

  test('invalid arguments and unknown prompts answer -32602', async () => {
    const missing = await expectError(harness.getPrompt('reply', {}, opts))
    assert.equal(missing.error.code, -32602)
    assert.deepEqual((missing.error.data as any).issues[0].path, 'message')

    const notANumber = await expectError(harness.getPrompt('brainstorm', { count: 'x' }, opts))
    assert.equal(notANumber.error.code, -32602)
    // Clients show only the message, so it names the argument and the problem.
    assert.equal(
      notANumber.error.message,
      'Invalid params: invalid prompt arguments: count: number value is required',
    )

    const res = await harness.request(
      'prompts/get',
      { name: 'reply', arguments: { message: 5 } },
      opts,
    )
    assert.equal(res.body.error.code, -32602)

    const unknown = await expectError(harness.getPrompt('nope', {}, opts))
    assert.equal(unknown.error.code, -32602)
  })

  test('a prompt that returns something else is an internal error', async () => {
    const err = await expectError(harness.getPrompt('broken', {}, opts))
    assert.equal(err.error.code, -32603)
  })
})

describe('startup checks', () => {
  test('refuse relative URIs and required parameters missing from the template', async () => {
    @mcpServer({ path: '/bad1' })
    class RelativeUri {
      @mcpResource({ uri: 'catalog' })
      catalog() {
        return ''
      }
    }
    await assert.rejects(createMcpHarness({ servers: [RelativeUri] }), /not an absolute URI/)

    @mcpServer({ path: '/bad2' })
    class MissingVariable {
      @mcpResourceTemplate({ uriTemplate: 'shop://orders/{orderId}' })
      order(params: OrderUri) {
        return params
      }
    }
    await assert.rejects(
      createMcpHarness({ servers: [MissingVariable] }),
      /required parameter 'id' is not a variable/,
    )
  })
})

describe('UriTemplate', () => {
  test('matches simple and reserved expansions', () => {
    const simple = new UriTemplate('db://{schema}/tables/{table}')
    assert.deepEqual(simple.match('db://public/tables/users'), { schema: 'public', table: 'users' })
    assert.equal(simple.match('db://public/tables/a/b'), undefined)
    assert.equal(simple.match('db://public/views/users'), undefined)

    const reserved = new UriTemplate('file:///{+path}')
    assert.deepEqual(reserved.match('file:///src/a.ts'), { path: 'src/a.ts' })
  })

  test('refuses unsupported operators', () => {
    assert.throws(() => new UriTemplate('x://{?query}'), /Unsupported URI template expression/)
    assert.throws(() => new UriTemplate('x://{a}/{a}'), /repeats the variable/)
  })
})
