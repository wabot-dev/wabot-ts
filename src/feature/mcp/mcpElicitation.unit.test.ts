import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { jwtGuard } from '@/addon/auth'
import { description } from '@/core/description'
import {
  isArray,
  isBoolean,
  isIn,
  isModel,
  isNumber,
  isOptional,
  isString,
} from '@/core/validation'
import { injectable, singleton } from '@/core/injection'
import { tools } from '@/feature/tool'
import {
  createMcpHarness,
  McpHarness,
  McpHarnessError,
  McpHarnessInputRequired,
  type McpInputHandler,
} from '@/testing'
import {
  elicitationSchema,
  type IMcpElicitResult,
  mcpPrompt,
  mcpResourceTemplate,
  mcpServer,
  McpRequestContext,
  McpRequestStateSigner,
} from '.'

class OrderId {
  @isString()
  @description('Order id')
  id: string = ''
}

class ConfirmDelete {
  @isBoolean()
  @description('Tick to delete the order for good')
  confirm: boolean = false
}

class Shipping {
  @isIn(['standard', 'express'])
  @description('How fast it ships')
  speed: string = 'standard'

  @isString()
  @isOptional()
  @description('Notes for the courier')
  notes?: string
}

class Contact {
  @isString()
  email: string = ''
}

class Toppings {
  @isArray()
  @isIn(['cheese', 'ham', 'olives'])
  toppings: string[] = []

  @isNumber()
  size: number = 30
}

class PromptArgs {
  @isString()
  topic: string = ''
}

class Tone {
  @isIn(['formal', 'casual'])
  tone: string = 'casual'
}

@singleton()
class Shop {
  orders = new Set(['o1', 'o2', 'o3'])
  /** Changes what the `rename` tool asks, to move the question between rounds. */
  version = 1
  connected = new Set<string>()
  /** Side effects that ran (to see what re-runs every round). */
  effects: string[] = []
}

@tools()
@injectable()
class ShopTools {
  constructor(
    private shop: Shop,
    private request: McpRequestContext,
  ) {}

  @description('Delete an order, after the user confirms')
  async deleteOrder(args: OrderId) {
    const answer = await this.request.elicit(ConfirmDelete, {
      message: `Delete order ${args.id}?`,
    })
    if (answer.action !== 'accept' || !answer.content.confirm) return `Order ${args.id} kept`
    this.shop.orders.delete(args.id)
    return `Order ${args.id} deleted`
  }

  @description('Delete an order, confirming only when the client can ask')
  async quickDelete(args: OrderId) {
    if (this.request.canElicit()) {
      const answer = await this.request.elicit(ConfirmDelete, { message: `Delete ${args.id}?` })
      if (answer.action !== 'accept' || !answer.content.confirm) return 'kept'
    }
    this.shop.orders.delete(args.id)
    return 'deleted'
  }

  @description('Check out: shipping first, then contact')
  async checkout() {
    this.shop.effects.push('checkout started')
    const shipping = await this.request.elicit(Shipping, { message: 'Shipping?' })
    if (shipping.action !== 'accept') return 'cancelled'
    const contact = await this.request.elicit(Contact, { message: 'Your email?' })
    if (contact.action !== 'accept') return 'cancelled'
    return `${shipping.content.speed} to ${contact.content.email}`
  }

  @description('Ask two things at once')
  async pizza() {
    const [toppings, contact] = await Promise.all([
      this.request.elicit(Toppings, { message: 'Toppings?', key: 'toppings' }),
      this.request.elicit(Contact, { message: 'Email?', key: 'contact' }),
    ])
    if (toppings.action !== 'accept' || contact.action !== 'accept') return 'no pizza'
    return `${toppings.content.size}cm ${toppings.content.toppings.join('+')} for ${contact.content.email}`
  }

  @description('Rename, with a question that depends on server state')
  async rename() {
    const answer = await this.request.elicit(Contact, {
      message: `Rename (v${this.shop.version})?`,
    })
    return answer.action === 'accept' ? `renamed by ${answer.content.email}` : 'not renamed'
  }

  @description('Connect a third-party account out of band')
  async connect() {
    if (!this.shop.connected.has('u1')) {
      const action = await this.request.elicitUrl({
        message: 'Connect your account',
        url: 'https://shop.test/connect',
      })
      if (action !== 'accept') return 'not connected'
      if (!this.shop.connected.has('u1')) return 'finish connecting in the browser, then retry'
    }
    return 'connected'
  }
}

@mcpServer({ path: '/mcp', name: 'shop', tools: [ShopTools] })
class ShopMcpServer {
  constructor(private request: McpRequestContext) {}

  @mcpPrompt({ description: 'Write about a topic, in a tone the user picks' })
  async write(args: PromptArgs) {
    const tone = await this.request.elicit(Tone, { message: 'Which tone?' })
    const picked = tone.action === 'accept' ? tone.content.tone : 'neutral'
    return `Write about ${args.topic} in a ${picked} tone`
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://reports/{id}', mimeType: 'text/plain' })
  async report(params: OrderId) {
    const answer = await this.request.elicit(ConfirmDelete, { message: 'Show the report?' })
    return answer.action === 'accept' && answer.content.confirm ? `report ${params.id}` : null
  }
}

@mcpServer({ path: '/secure', name: 'secure', tools: [ShopTools] })
@jwtGuard()
class SecureMcpServer {}

let harness: McpHarness
const accept =
  (content: Record<string, string | number | boolean | string[]>): McpInputHandler =>
  () => ({ action: 'accept', content })

before(async () => {
  harness = await createMcpHarness({ servers: [ShopMcpServer, SecureMcpServer], jwt: true })
})

after(() => harness.close())

function text(result: { content: unknown[] }): string {
  return (result.content[0] as { text: string }).text
}

describe('elicitation in tools', () => {
  test('the tool stops, the client answers, the retried call completes', async () => {
    const client = harness.withElicitation(accept({ confirm: true }))
    const result = await client.callTool('deleteOrder', { id: 'o1' })
    assert.equal(text(result), 'Order o1 deleted')
    assert.equal(client.asked.length, 1)
    assert.deepEqual(client.asked[0], {
      key: 'input-1',
      request: {
        method: 'elicitation/create',
        params: {
          mode: 'form',
          message: 'Delete order o1?',
          requestedSchema: {
            type: 'object',
            properties: {
              confirm: {
                type: 'boolean',
                description: 'Tick to delete the order for good',
                default: false,
              },
            },
            required: ['confirm'],
          },
        },
      },
    })
  })

  test('a declined or cancelled form reaches the tool as such', async () => {
    for (const action of ['decline', 'cancel'] as const) {
      const result = await harness
        .withElicitation(() => ({ action }))
        .callTool('deleteOrder', { id: 'o2' })
      assert.equal(text(result), 'Order o2 kept')
    }
  })

  test('the first response is an interim input_required, without cache hints', async () => {
    const response = await harness.request(
      'tools/call',
      { name: 'deleteOrder', arguments: { id: 'o2' } },
      { clientCapabilities: { elicitation: {} } },
    )
    const result = response.body.result
    assert.equal(result.resultType, 'input_required')
    assert.deepEqual(Object.keys(result.inputRequests), ['input-1'])
    assert.equal(typeof result.requestState, 'string')
    assert.equal(result.ttlMs, undefined)
    assert.equal(result.cacheScope, undefined)
    assert.deepEqual(result._meta['io.modelcontextprotocol/serverInfo'].name, 'shop')
  })

  test('without a handler the typed helper throws with the interim result', async () => {
    await assert.rejects(
      harness.callTool('deleteOrder', { id: 'o2' }, { clientCapabilities: { elicitation: {} } }),
      (err: McpHarnessInputRequired) =>
        err instanceof McpHarnessInputRequired && 'input-1' in err.result.inputRequests!,
    )
  })

  test('a client that cannot elicit gets -32021, never an input request', async () => {
    const response = await harness.request('tools/call', {
      name: 'deleteOrder',
      arguments: { id: 'o2' },
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.error.code, -32021)
    assert.deepEqual(response.body.error.data, {
      requiredCapabilities: { elicitation: { form: {} } },
    })
  })

  test('canElicit lets a tool fall back when the client cannot ask', async () => {
    const result = await harness.callTool('quickDelete', { id: 'o3' })
    assert.equal(text(result), 'deleted')
    const asked = harness.withElicitation(() => ({ action: 'decline' }))
    assert.equal(text(await asked.callTool('quickDelete', { id: 'o2' })), 'kept')
  })

  test('sequential questions take one round each and earlier answers are kept', async () => {
    const shop = harness.container.resolve(Shop)
    shop.effects = []
    const client = harness.withElicitation((request): IMcpElicitResult =>
      request.params.message === 'Shipping?'
        ? { action: 'accept', content: { speed: 'express' } }
        : { action: 'accept', content: { email: 'ana@shop.test' } },
    )
    assert.equal(text(await client.callTool('checkout')), 'express to ana@shop.test')
    assert.deepEqual(
      client.asked.map((a) => a.key),
      ['input-1', 'input-2'],
    )
    // The tool runs from the start on every round.
    assert.deepEqual(shop.effects, ['checkout started', 'checkout started', 'checkout started'])
  })

  test('field initializers become the form defaults', () => {
    assert.deepEqual(elicitationSchema(Shipping), {
      type: 'object',
      properties: {
        speed: {
          type: 'string',
          description: 'How fast it ships',
          enum: ['standard', 'express'],
          default: 'standard',
        },
        notes: { type: 'string', description: 'Notes for the courier' },
      },
      required: ['speed'],
    })
    assert.deepEqual(elicitationSchema(Toppings).properties, {
      toppings: { type: 'array', items: { type: 'string', enum: ['cheese', 'ham', 'olives'] } },
      size: { type: 'number', default: 30 },
    })
  })

  test('questions asked together go out in one round', async () => {
    const client = harness.withElicitation((_request, key): IMcpElicitResult =>
      key === 'toppings'
        ? { action: 'accept', content: { toppings: ['cheese', 'ham'], size: 40 } }
        : { action: 'accept', content: { email: 'leo@shop.test' } },
    )
    assert.equal(text(await client.callTool('pizza')), '40cm cheese+ham for leo@shop.test')
    assert.deepEqual(
      client.asked.map((a) => a.key),
      ['toppings', 'contact'],
    )
  })

  test('content that does not fit the form is asked again', async () => {
    let calls = 0
    const client = harness.withElicitation(() =>
      ++calls === 1
        ? { action: 'accept', content: { confirm: 'yes' } }
        : { action: 'accept', content: { confirm: true } },
    )
    harness.container.resolve(Shop).orders.add('o9')
    assert.equal(text(await client.callTool('deleteOrder', { id: 'o9' })), 'Order o9 deleted')
    assert.equal(client.asked.length, 2)
  })

  test('a retry that leaves the question unanswered is asked again', async () => {
    const first = await harness.request(
      'tools/call',
      { name: 'deleteOrder', arguments: { id: 'o2' } },
      { clientCapabilities: { elicitation: {} } },
    )
    const retry = await harness.request(
      'tools/call',
      {
        name: 'deleteOrder',
        arguments: { id: 'o2' },
        requestState: first.body.result.requestState,
      },
      { clientCapabilities: { elicitation: {} } },
    )
    assert.equal(retry.body.result.resultType, 'input_required')
    assert.deepEqual(Object.keys(retry.body.result.inputRequests), ['input-1'])
  })

  test('an answer only counts for the question it was given to', async () => {
    const shop = harness.container.resolve(Shop)
    shop.version = 1
    const capabilities = { clientCapabilities: { elicitation: {} } }
    const first = await harness.request(
      'tools/call',
      { name: 'rename', arguments: {} },
      capabilities,
    )
    shop.version = 2 // the question at input-1 is now another one
    const retry = await harness.request(
      'tools/call',
      {
        name: 'rename',
        arguments: {},
        requestState: first.body.result.requestState,
        inputResponses: { 'input-1': { action: 'accept', content: { email: 'x@shop.test' } } },
      },
      capabilities,
    )
    assert.equal(retry.body.result.resultType, 'input_required')
    assert.equal(retry.body.result.inputRequests['input-1'].params.message, 'Rename (v2)?')
  })

  test('responses the server never asked for are ignored', async () => {
    const capabilities = { clientCapabilities: { elicitation: {} } }
    const params = { name: 'rename', arguments: {} }
    const first = await harness.request('tools/call', params, capabilities)
    const retry = await harness.request(
      'tools/call',
      {
        ...params,
        requestState: first.body.result.requestState,
        inputResponses: {
          'input-1': { action: 'accept', content: { email: 'z@shop.test' } },
          'input-7': { action: 'accept', content: { email: 'nobody@shop.test' } },
          extra: { anything: true },
        },
      },
      capabilities,
    )
    assert.equal(retry.body.result.resultType, 'complete')
    assert.equal(text(retry.body.result), 'renamed by z@shop.test')
  })

  test('a malformed response is invalid params', async () => {
    const capabilities = { clientCapabilities: { elicitation: {} } }
    const first = await harness.request(
      'tools/call',
      { name: 'deleteOrder', arguments: { id: 'o2' } },
      capabilities,
    )
    const retry = await harness.request(
      'tools/call',
      {
        name: 'deleteOrder',
        arguments: { id: 'o2' },
        requestState: first.body.result.requestState,
        inputResponses: { 'input-1': { action: 'yes' } },
      },
      capabilities,
    )
    assert.equal(retry.body.error.code, -32602)
  })
})

describe('request state', () => {
  const capabilities = { clientCapabilities: { elicitation: {} } }

  async function firstState(client = harness as Pick<McpHarness, 'request'>, path = '/mcp') {
    const first = await client.request(
      'tools/call',
      { name: 'deleteOrder', arguments: { id: 'o2' } },
      { ...capabilities, path },
    )
    return first.body.result.requestState as string
  }

  async function retryWith(
    requestState: unknown,
    args: Record<string, unknown> = { id: 'o2' },
    client = harness as Pick<McpHarness, 'request'>,
    path = '/mcp',
  ) {
    return client.request(
      'tools/call',
      {
        name: 'deleteOrder',
        arguments: args,
        requestState,
        inputResponses: { 'input-1': { action: 'accept', content: { confirm: true } } },
      },
      { ...capabilities, path },
    )
  }

  test('a tampered state is refused', async () => {
    const state = await firstState()
    const [payload, mac] = state.split('.')
    const forged = JSON.parse(Buffer.from(payload!, 'base64url').toString())
    forged.r = 'another request'
    const tampered = `${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${mac}`
    for (const bad of [tampered, 'garbage', `${payload}.AAAA`, 42]) {
      const response = await retryWith(bad)
      assert.equal(response.body.error?.code, -32602, String(bad))
      assert.match(response.body.error.message, /requestState/)
    }
  })

  test('a state is refused on another request', async () => {
    const response = await retryWith(await firstState(), { id: 'o3' })
    assert.equal(response.body.error.code, -32602)
    assert.match(response.body.error.message, /another request/)
  })

  test('a state is refused for another caller', async () => {
    const ana = harness.as({ userId: 'ana' })
    const bob = harness.as({ userId: 'bob' })
    const state = await firstState(ana, '/secure')
    const stolen = await retryWith(state, { id: 'o2' }, bob, '/secure')
    assert.equal(stolen.body.error.code, -32602)
    assert.match(stolen.body.error.message, /another caller/)

    // A fresh token for the same user still matches: iat/exp are not identity.
    const same = await retryWith(state, { id: 'o2' }, harness.as({ userId: 'ana' }), '/secure')
    assert.equal(same.body.result.resultType, 'complete')
  })

  test('an expired state is refused', () => {
    const env = { requireString: () => 'secret', requireNumber: () => -1 } as any
    const signer = new McpRequestStateSigner(env)
    const binding = { principal: 'p', request: 'r' }
    const state = signer.sign({ ...binding, answers: {}, asked: {} })
    assert.throws(() => signer.verify(state, binding), /expired/)
  })

  test('instances sharing MCP_STATE_SECRET accept each other’s state', () => {
    const env = { requireString: () => 'shared', requireNumber: () => 900 } as any
    const binding = { principal: 'p', request: 'r' }
    const state = new McpRequestStateSigner(env).sign({
      ...binding,
      answers: {},
      asked: { k: 'q' },
    })
    assert.deepEqual(new McpRequestStateSigner(env).verify(state, binding).asked, { k: 'q' })
    const other = { requireString: () => 'other', requireNumber: () => 900 } as any
    assert.throws(() => new McpRequestStateSigner(other).verify(state, binding), /verification/)
  })
})

describe('elicitation in prompts and resources', () => {
  test('prompts/get asks, then completes', async () => {
    const client = harness.withElicitation(accept({ tone: 'formal' }))
    const prompt = await client.getPrompt('write', { topic: 'tea' })
    assert.deepEqual(prompt.messages, [
      { role: 'user', content: { type: 'text', text: 'Write about tea in a formal tone' } },
    ])
  })

  test('resources/read asks, then completes uncached', async () => {
    const client = harness.withElicitation(accept({ confirm: true }))
    const result = await client.readResource('shop://reports/r1')
    assert.equal((result.contents[0] as { text: string }).text, 'report r1')
    assert.equal(result.ttlMs, 0)
  })

  test('a client that cannot elicit gets -32021 there too', async () => {
    await assert.rejects(
      harness.getPrompt('write', { topic: 'tea' }),
      (err: McpHarnessError) => err.status === 400 && err.error.code === -32021,
    )
  })
})

describe('URL elicitation', () => {
  test('a client without url mode gets -32021 naming it', async () => {
    const formOnly = harness.withElicitation(() => ({ action: 'accept' }), ['form'])
    await assert.rejects(
      formOnly.callTool('connect'),
      (err: McpHarnessError) =>
        err.error.code === -32021 &&
        JSON.stringify(err.error.data) === '{"requiredCapabilities":{"elicitation":{"url":{}}}}',
    )
  })

  test('accepting is consent, not completion: the tool checks its own state', async () => {
    const shop = harness.container.resolve(Shop)
    const client = harness.withElicitation(() => ({ action: 'accept' }))
    assert.equal(
      text(await client.callTool('connect')),
      'finish connecting in the browser, then retry',
    )
    assert.deepEqual(client.asked[0]!.request.params, {
      mode: 'url',
      message: 'Connect your account',
      url: 'https://shop.test/connect',
    })

    // The out-of-band flow completes; the user tries again.
    const connecting = harness.withElicitation(() => {
      shop.connected.add('u1')
      return { action: 'accept' }
    })
    assert.equal(text(await connecting.callTool('connect')), 'connected')
  })
})

test('elicitation forms refuse nested models', () => {
  class Nested {
    @isModel(Contact)
    contact: Contact = new Contact()
  }
  assert.throws(() => elicitationSchema(Nested), /Nested.contact: elicitation forms only take/)
})
