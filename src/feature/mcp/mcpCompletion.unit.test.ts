import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { jwtGuard } from '@/addon/auth'
import { Auth } from '@/core/auth'
import { description } from '@/core/description'
import { isBoolean, isIn, isNumber, isOptional, isString } from '@/core/validation'
import { createMcpHarness, McpHarness, McpHarnessError, type McpTestClient } from '@/testing'
import {
  type IMcpCompletionContext,
  mcpCompletion,
  mcpPrompt,
  mcpResource,
  mcpResourceTemplate,
  mcpServer,
} from '.'

class ReviewArgs {
  @isIn(['python', 'typescript', 'rust', 'cpython'])
  @description('Language of the code')
  language: string = ''

  @isString()
  @description('Framework it uses')
  framework: string = ''

  @isBoolean()
  @isOptional()
  @description('Be strict')
  strict?: boolean

  @isString()
  @isOptional()
  @description('Free notes')
  notes?: string
}

class OrderUri {
  @isString()
  id: string = ''
}

class ItemUri {
  @isIn(['tea', 'coffee'])
  kind: string = ''

  @isNumber()
  page: number = 1
}

const FRAMEWORKS: Record<string, string[]> = {
  python: ['flask', 'fastapi', 'django'],
  typescript: ['express', 'nest', 'wabot'],
}

const ORDERS: Record<string, string[]> = {
  u1: ['A-100', 'A-101', 'B-200'],
  u2: ['A-900'],
}

@mcpServer({ name: 'shop' })
@jwtGuard()
class ShopMcpServer {
  constructor(private auth: Auth<{ userId: string }>) {}

  @mcpPrompt({ description: 'Review code' })
  review(args: ReviewArgs) {
    return `Review ${args.language} code using ${args.framework}`
  }

  // Depends on another argument the user already chose.
  @mcpCompletion('review', 'framework')
  frameworks(value: string, context: IMcpCompletionContext) {
    const all = FRAMEWORKS[context.arguments.language ?? ''] ?? []
    return all.filter((f) => f.startsWith(value))
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://orders/{id}' })
  order(params: OrderUri) {
    return ORDERS[this.auth.require().userId]?.includes(params.id) ? `order ${params.id}` : null
  }

  // Only the caller's own orders.
  @mcpCompletion('order', 'id')
  orderIds(value: string) {
    return (ORDERS[this.auth.require().userId] ?? []).filter((id) => id.startsWith(value))
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://items/{kind}/{page}' })
  items(params: ItemUri) {
    return `${params.kind} page ${params.page}`
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://codes/{code}/{region}' })
  code(params: { code: string; region: string }) {
    return params.code
  }

  // One method for two arguments; more matches than one response holds.
  @mcpCompletion('code', 'code')
  @mcpCompletion('code', 'region')
  codes(value: string, context: IMcpCompletionContext) {
    if (context.argument === 'region') {
      return { values: ['eu', 'us'], total: 7, hasMore: true }
    }
    return Array.from({ length: 250 }, (_, i) => `${value}${i}`)
  }

  @mcpResource({ uri: 'shop://catalog' })
  catalog() {
    return 'tea, coffee'
  }
}

@mcpServer({ path: '/plain', name: 'plain' })
class PlainMcpServer {
  @mcpPrompt()
  hello(args: { name: string }) {
    return `Hello ${args.name}`
  }
}

let harness: McpHarness
let u1: McpTestClient

before(async () => {
  harness = await createMcpHarness({ servers: [ShopMcpServer, PlainMcpServer], jwt: true })
  u1 = harness.as({ userId: 'u1' })
})

after(() => harness.close())

describe('completion/complete', () => {
  test('a server with something to complete declares completions', async () => {
    assert.deepEqual((await u1.discover()).capabilities.completions, {})
    const plain = await harness.discover({ path: '/plain' })
    assert.equal(plain.capabilities.completions, undefined)
  })

  test('@isIn arguments complete by themselves: prefix matches first, then the rest', async () => {
    assert.deepEqual(await u1.completePrompt('review', 'language', 'py'), {
      values: ['python', 'cpython'],
    })
    assert.deepEqual(await u1.completePrompt('review', 'language', 'PY'), {
      values: ['python', 'cpython'],
    })
    assert.deepEqual(await u1.completePrompt('review', 'language', ''), {
      values: ['python', 'typescript', 'rust', 'cpython'],
    })
    assert.deepEqual(await u1.completePrompt('review', 'strict', 't'), { values: ['true'] })
    assert.deepEqual(await u1.completeResource('shop://items/{kind}/{page}', 'kind', 'c'), {
      values: ['coffee'],
    })
  })

  test('a completion method sees the other arguments already chosen', async () => {
    assert.deepEqual(await u1.completePrompt('review', 'framework', 'f', { language: 'python' }), {
      values: ['flask', 'fastapi'],
    })
    assert.deepEqual(
      await u1.completePrompt('review', 'framework', 'e', { language: 'typescript' }),
      { values: ['express'] },
    )
    assert.deepEqual(await u1.completePrompt('review', 'framework', 'f'), { values: [] })
  })

  test('suggestions run per request, as the caller', async () => {
    assert.deepEqual(await u1.completeResource('shop://orders/{id}', 'id', 'A'), {
      values: ['A-100', 'A-101'],
    })
    const u2 = harness.as({ userId: 'u2' })
    assert.deepEqual(await u2.completeResource('shop://orders/{id}', 'id', 'A'), {
      values: ['A-900'],
    })
    await assert.rejects(
      harness.completeResource('shop://orders/{id}', 'id', 'A'),
      (err: McpHarnessError) => err.status === 401,
    )
  })

  test('an argument with nothing to suggest gets no values', async () => {
    assert.deepEqual(await u1.completePrompt('review', 'notes', 'x'), { values: [] })
    assert.deepEqual(await u1.completeResource('shop://items/{kind}/{page}', 'page', '1'), {
      values: [],
    })
  })

  test('at most 100 values go out; total and hasMore announce the rest', async () => {
    const many = await u1.completeResource('shop://codes/{code}/{region}', 'code', 'X')
    assert.equal(many.values.length, 100)
    assert.equal(many.values[0], 'X0')
    assert.equal(many.total, 250)
    assert.equal(many.hasMore, true)

    const region = await u1.completeResource('shop://codes/{code}/{region}', 'region', '')
    assert.deepEqual(region, { values: ['eu', 'us'], total: 7, hasMore: true })
  })

  test('the result has no cache hints and carries the server info', async () => {
    const response = await u1.request('completion/complete', {
      ref: { type: 'ref/prompt', name: 'review' },
      argument: { name: 'language', value: 'r' },
    })
    const result = response.body.result
    assert.equal(result.resultType, 'complete')
    assert.deepEqual(result.completion, { values: ['rust', 'typescript'] })
    assert.equal(result.ttlMs, undefined)
    assert.equal(result._meta['io.modelcontextprotocol/serverInfo'].name, 'shop')
  })

  test('unknown targets and malformed params are invalid params', async () => {
    const bad: Record<string, unknown>[] = [
      { ref: { type: 'ref/prompt', name: 'nope' }, argument: { name: 'x', value: '' } },
      { ref: { type: 'ref/resource', uri: 'shop://nope/{x}' }, argument: { name: 'x', value: '' } },
      { ref: { type: 'ref/resource', uri: 'shop://catalog' }, argument: { name: 'x', value: '' } },
      { ref: { type: 'ref/prompt', name: 'review' }, argument: { name: 'nope', value: '' } },
      { ref: { type: 'ref/tool', name: 'review' }, argument: { name: 'language', value: '' } },
      { ref: { type: 'ref/prompt', name: 'review' }, argument: { name: 'language', value: 3 } },
      { ref: { type: 'ref/prompt', name: 'review' }, argument: 'language' },
      {
        ref: { type: 'ref/prompt', name: 'review' },
        argument: { name: 'framework', value: '' },
        context: { arguments: { language: 1 } },
      },
    ]
    for (const params of bad) {
      const response = await u1.request('completion/complete', params)
      assert.equal(response.body.error?.code, -32602, JSON.stringify(params))
    }
  })

  test('a server with nothing to complete does not know the method', async () => {
    const response = await harness.request(
      'completion/complete',
      { ref: { type: 'ref/prompt', name: 'hello' }, argument: { name: 'name', value: '' } },
      { path: '/plain' },
    )
    assert.equal(response.status, 404)
    assert.equal(response.body.error.code, -32601)
  })
})

describe('@mcpCompletion validation', () => {
  test('naming no prompt or template fails at startup', async () => {
    @mcpServer({ path: '/bad-target' })
    class BadTarget {
      @mcpCompletion('missing', 'x')
      complete() {
        return []
      }
    }
    await assert.rejects(
      createMcpHarness({ servers: [BadTarget] }),
      /@mcpCompletion\('missing', …\) names no @mcpPrompt or @mcpResourceTemplate/,
    )
  })

  test('naming an argument the target does not have fails at startup', async () => {
    @mcpServer({ path: '/bad-argument' })
    class BadArgument {
      @mcpResourceTemplate({ uriTemplate: 'x://items/{id}' })
      item() {
        return 'item'
      }

      @mcpCompletion('item', 'name')
      complete() {
        return []
      }
    }
    await assert.rejects(
      createMcpHarness({ servers: [BadArgument] }),
      /'name' is not an argument of BadArgument.item/,
    )
  })

  test('two methods completing the same argument fail at startup', async () => {
    @mcpServer({ path: '/twice' })
    class Twice {
      @mcpResourceTemplate({ uriTemplate: 'x://items/{id}' })
      item() {
        return 'item'
      }

      @mcpCompletion('item', 'id')
      first() {
        return []
      }

      @mcpCompletion('item', 'id')
      second() {
        return []
      }
    }
    await assert.rejects(
      createMcpHarness({ servers: [Twice] }),
      /item.id is already completed by Twice.first/,
    )
  })
})
