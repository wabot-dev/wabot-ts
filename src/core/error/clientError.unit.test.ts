import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'
import { h } from 'preact'
import { Socket } from 'socket.io'

import { TeamAdminError } from '@/addon/mcp-teams/members/TeamMembership'
import { description, DescriptionMetadataStore } from '@/core/description'
import { container, Container, injectable } from '@/core/injection'
import { isNotEmpty, isString } from '@/core/validation'
import { onGet, onPost, restController } from '@/feature/rest-controller'
import {
  handshakeMiddlewares,
  IHandshakeMiddleware,
  onSocketEvent,
  socketController,
} from '@/feature/socket-controller'
import { action, uiController, view } from '@/feature/ui-controller'
import { tools, ToolInvoker, ToolMetadataStore } from '@/feature/tool'
import { createRestHarness, RestHarness } from '@/testing/restHarness'
import { createSocketHarness, SocketHarness } from '@/testing/socketHarness'
import { createUiHarness, UiHarness } from '@/testing/uiHarness'

import { CustomError } from './CustomError'
import { clientError } from './clientError'

// What a driver error looks like: it names a host the client has no business knowing.
const INTERNAL = 'connect ECONNREFUSED 10.0.0.5:5432'
const internal = () => new Error(INTERNAL)
const notFound = () =>
  new CustomError({
    httpCode: 404,
    code: 'ORDER_NOT_FOUND',
    message: 'order o_1 not found',
    humanMessage: 'No encontramos ese pedido',
    info: { orderId: 'o_1' },
  })

describe('clientError', () => {
  test('in production a 4xx keeps its message and fields, never the stack', () => {
    const { status, error } = clientError(notFound(), true)
    assert.equal(status, 404)
    assert.deepEqual(error, {
      message: 'order o_1 not found',
      humanMessage: 'No encontramos ese pedido',
      code: 'ORDER_NOT_FOUND',
      info: { orderId: 'o_1' },
    })
  })

  test('in production an unexpected error only says that it failed', () => {
    assert.deepEqual(clientError(internal(), true), {
      status: 500,
      error: { message: 'Internal error' },
    })
  })

  test('in production a 5xx CustomError keeps its status and its humanMessage, nothing else', () => {
    const draining = new CustomError({
      httpCode: 503,
      code: 'SHUTTING_DOWN',
      message: 'draining node 10.0.0.7',
      humanMessage: 'Estamos en mantenimiento, intenta en unos minutos',
      info: { node: '10.0.0.7' },
    })
    assert.deepEqual(clientError(draining, true), {
      status: 503,
      error: {
        message: 'Internal error',
        humanMessage: 'Estamos en mantenimiento, intenta en unos minutos',
      },
    })
  })

  test('in production an error without humanMessage says only Internal error', () => {
    const plain = new CustomError({ httpCode: 500, code: 'DB_DOWN', message: INTERNAL })
    assert.deepEqual(clientError(plain, true).error, { message: 'Internal error' })
  })

  test('a team admin refusal is a 4xx: the agent reads why, also in production', () => {
    const { status, error } = clientError(
      new TeamAdminError('Only the owner can change team roles'),
      true,
    )
    assert.equal(status, 400)
    assert.equal(error.message, 'Only the owner can change team roles')
  })

  test('outside production the whole error goes out, stack included', () => {
    const { status, error } = clientError(internal(), false)
    assert.equal(status, 500)
    assert.equal(error.message, INTERNAL)
    assert.match(String(error.stack), /clientError\.unit\.test/)
  })

  test('a thrown value that is not an Error', () => {
    assert.deepEqual(clientError('boom', true), {
      status: 500,
      error: { message: 'Internal error' },
    })
    assert.deepEqual(clientError('boom', false), { status: 500, error: { message: 'boom' } })
    assert.deepEqual(clientError({ message: 'bad' }, false).error, { message: 'bad' })
    assert.deepEqual(clientError(undefined, false).error, { message: 'Unknown error' })
  })

  test('an httpCode that is not an error status counts as 500', () => {
    for (const httpCode of [200, 302, 0, 1000, 404.5]) {
      const { status, error } = clientError(new CustomError({ httpCode, message: 'x' }), true)
      assert.equal(status, 500, `httpCode ${httpCode}`)
      assert.equal(error.message, 'Internal error')
    }
  })
})

// End to end: every place that answers a client applies the rule.

@tools()
class LeakyTools {
  @description('Fails with a driver error')
  explode() {
    throw internal()
  }

  @description('Fails with an outage the person may read about')
  maintenance() {
    throw new CustomError({
      httpCode: 503,
      message: 'draining node 10.0.0.7',
      humanMessage: 'Estamos en mantenimiento',
    })
  }

  @description('Looks for an order that does not exist')
  missing() {
    throw notFound()
  }
}

const toolInvoker = () =>
  new ToolInvoker(
    [LeakyTools],
    container as unknown as Container,
    container.resolve(ToolMetadataStore),
    container.resolve(DescriptionMetadataStore),
  )

// The model reads the same whatever NODE_ENV says: what it gets is part of how the app behaves.
for (const nodeEnv of ['development', 'production']) {
  describe(`tool errors with NODE_ENV=${nodeEnv}`, () => {
    const previous = process.env.NODE_ENV
    before(() => {
      process.env.NODE_ENV = nodeEnv
    })
    after(() => restoreNodeEnv(previous))

    test('an unexpected error reaches the model as Internal error, never the driver error', async () => {
      const result = await toolInvoker().invoke('explode', {})
      assert.equal(result.isError, true)
      assert.deepEqual(JSON.parse(result.text), { message: 'Internal error' })
    })

    test('a 5xx with humanMessage gives the model what it can tell the person', async () => {
      const result = await toolInvoker().invoke('maintenance', {})
      assert.deepEqual(JSON.parse(result.text), {
        message: 'Internal error',
        humanMessage: 'Estamos en mantenimiento',
      })
    })

    test('a 4xx keeps its message and code so the model can act on it', async () => {
      const result = await toolInvoker().invoke('missing', {})
      assert.deepEqual(JSON.parse(result.text), {
        message: 'order o_1 not found',
        humanMessage: 'No encontramos ese pedido',
        code: 'ORDER_NOT_FOUND',
        info: { orderId: 'o_1' },
      })
    })
  })
}

class NameRequest {
  @isString()
  @isNotEmpty()
  name: string = ''
}

@restController('/api')
class LeakyRestController {
  @onGet('/internal')
  async internal() {
    throw internal()
  }

  @onGet('/missing')
  async missing() {
    throw notFound()
  }

  @onPost('/names')
  async names(req: NameRequest) {
    return { name: req.name }
  }
}

@uiController('/f')
class LeakyUiController {
  @view()
  index() {
    return h('main', null, 'Form')
  }

  @view('broken')
  broken(): never {
    throw internal()
  }

  @view('maintenance')
  maintenance(): never {
    throw new CustomError({
      httpCode: 503,
      message: 'draining node 10.0.0.7',
      humanMessage: 'Estamos en mantenimiento',
    })
  }

  @action()
  submit() {
    throw internal()
  }

  @action()
  find() {
    throw notFound()
  }
}

@injectable()
class BrokenHandshake implements IHandshakeMiddleware {
  async handle(): Promise<void> {
    throw internal()
  }
}

@injectable()
class RefusingHandshake implements IHandshakeMiddleware {
  async handle(): Promise<void> {
    throw new CustomError({ httpCode: 401, message: 'token required' })
  }
}

@socketController('room')
class LeakySocketController {
  @onSocketEvent('boom')
  async onBoom(_socket: Socket) {
    throw internal()
  }

  @onSocketEvent('missing')
  async onMissing(_socket: Socket) {
    throw notFound()
  }
}

@socketController('broken')
@handshakeMiddlewares([BrokenHandshake])
class BrokenSocketController {}

@socketController('refused')
@handshakeMiddlewares([RefusingHandshake])
class RefusedSocketController {}

describe('in production', () => {
  const nodeEnv = process.env.NODE_ENV
  let rest: RestHarness
  let ui: UiHarness
  let sockets: SocketHarness

  before(async () => {
    process.env.NODE_ENV = 'production'
    rest = await createRestHarness({ controllers: [LeakyRestController] })
    ui = await createUiHarness({ controllers: [LeakyUiController] })
    sockets = await createSocketHarness({
      controllers: [LeakySocketController, BrokenSocketController, RefusedSocketController],
    })
  })

  after(async () => {
    await Promise.all([rest.close(), ui.close(), sockets.close()])
    restoreNodeEnv(nodeEnv)
  })

  test('REST: an unexpected error answers 500 Internal error', async () => {
    const res = await rest.request('GET', '/api/internal')
    assert.equal(res.status, 500)
    assert.deepEqual(res.body, { error: { message: 'Internal error' } })
  })

  test('REST: a CustomError 4xx keeps its message and code, without the stack', async () => {
    const res = await rest.request('GET', '/api/missing')
    assert.equal(res.status, 404)
    assert.equal(res.body.error.message, 'order o_1 not found')
    assert.equal(res.body.error.code, 'ORDER_NOT_FOUND')
    assert.equal(res.body.error.stack, undefined)
  })

  test('REST: a validation error still says which field failed', async () => {
    const res = await rest.request('POST', '/api/names', { body: { name: '' } })
    assert.equal(res.status, 400)
    assert.ok(res.body.error.info, 'validation details stay')
    assert.equal(res.body.error.stack, undefined)
  })

  test('UI action: an unexpected error answers 500 Internal error', async () => {
    const res = await ui.request('POST', '/f/_action/submit', { body: {} })
    assert.equal(res.status, 500)
    assert.deepEqual(res.json(), { error: { message: 'Internal error' } })
  })

  test('UI action: a CustomError 4xx keeps its message, without the stack', async () => {
    const res = await ui.request('POST', '/f/_action/find', { body: {} })
    assert.equal(res.status, 404)
    assert.equal(res.json().error.message, 'order o_1 not found')
    assert.equal(res.json().error.stack, undefined)
  })

  test('UI view: the error page shows neither the message nor the stack', async () => {
    const res = await ui.request('GET', '/f/broken')
    assert.equal(res.status, 500)
    assert.match(res.text, /Internal error/)
    assert.doesNotMatch(res.text, /ECONNREFUSED|10\.0\.0\.5|<pre>/)
  })

  test('UI view: the error page shows the humanMessage of a 5xx', async () => {
    const res = await ui.request('GET', '/f/maintenance')
    assert.equal(res.status, 503)
    assert.match(res.text, /Estamos en mantenimiento/)
    assert.doesNotMatch(res.text, /draining|10\.0\.0\.7/)
  })

  test('socket event: the ack says Internal error', async () => {
    const socket = await sockets.connect('room')
    assert.deepEqual(await socket.emitWithAck('boom', {}), {
      error: { message: 'Internal error' },
    })
  })

  test('socket event: a CustomError 4xx keeps its message, without the stack', async () => {
    const socket = await sockets.connect('room')
    const { error } = await socket.emitWithAck('missing', {})
    assert.equal(error.message, 'order o_1 not found')
    assert.equal(error.code, 'ORDER_NOT_FOUND')
    assert.equal(error.stack, undefined)
  })

  test('socket handshake: an unexpected error reaches the client as Internal error', async () => {
    await assert.rejects(sockets.connect('broken'), { message: 'Internal error' })
  })

  test('socket handshake: a refusal still says why', async () => {
    await assert.rejects(sockets.connect('refused'), { message: 'token required' })
  })
})

function restoreNodeEnv(value: string | undefined) {
  if (value === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = value
}
