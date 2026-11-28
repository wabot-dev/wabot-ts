import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test, { after, before, beforeEach, describe } from 'node:test'

import { description } from '@/core/description'
import { isNumber, isString } from '@/core/validation'
import { toolOptions, tools } from '@/feature/tool'
import { createMcpHarness, McpHarness, McpHarnessError } from '@/testing'
import { defineWidget, MCP_APP_MIME_TYPE, MCP_APPS_PROTOCOL_VERSION, mcpServer, mcpWidget } from '.'
import {
  type IWidgetTransport,
  setWidgetBridge,
  useWidget,
  WidgetBridge,
  widgetState,
} from './app/bridge'
import { buildWidgetHtml } from './app/WidgetBundler'
import OrderCard from './__fixtures__/OrderCard.widget'

const fixture = (name: string) =>
  fileURLToPath(new URL(`../../../src/feature/mcp/__fixtures__/${name}`, import.meta.url))

class OrderView {
  @isString()
  id!: string

  @isNumber()
  total!: number
}

class OrderArgs {
  @isString()
  @description('Order id')
  id!: string
}

/** Defined in the test file: never discovered, so it has no HTML to serve. */
const Undiscovered = defineWidget(function Undiscovered() {
  return null
})

@tools()
class OrderTools {
  @description('Show an order')
  @toolOptions({ returns: OrderView })
  @mcpWidget(OrderCard)
  showOrder(args: OrderArgs) {
    return { id: args.id, total: 1250 }
  }

  @description('Refresh an order from the widget')
  @mcpWidget(OrderCard, { visibility: ['app'] })
  refreshOrder(args: OrderArgs) {
    return { id: args.id, total: 1300 }
  }

  @description('Plain tool')
  ping() {
    return 'pong'
  }

  @description('Tool whose widget was never discovered')
  @mcpWidget(Undiscovered)
  lost() {
    return 'lost'
  }
}

@mcpServer({ name: 'shop', tools: [OrderTools] })
class WidgetMcpServer {}

let harness: McpHarness

before(async () => {
  harness = await createMcpHarness({
    servers: [WidgetMcpServer],
    widgetFiles: [fixture('OrderCard.widget.tsx')],
  })
})

after(async () => {
  await harness.close()
})

describe('clients that render widgets', () => {
  test('see _meta.ui on linked tools, app-only tools included', async () => {
    const tools = await harness.withAppsSupport().listTools()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    assert.deepEqual(byName.showOrder!._meta, { ui: { resourceUri: 'ui://shop/OrderCard' } })
    assert.deepEqual(byName.refreshOrder!._meta, {
      ui: { resourceUri: 'ui://shop/OrderCard', visibility: ['app'] },
    })
    assert.equal(byName.ping!._meta, undefined)
  })

  test('list the ui:// resource with its sandbox settings', async () => {
    const resources = await harness.withAppsSupport().listResources()
    assert.deepEqual(
      resources.find((r) => r.uri === 'ui://shop/OrderCard'),
      {
        uri: 'ui://shop/OrderCard',
        name: 'OrderCard',
        title: 'Order card',
        description: 'Shows one order',
        mimeType: MCP_APP_MIME_TYPE,
        _meta: {
          ui: {
            csp: { connectDomains: ['https://api.shop.test'] },
            permissions: { clipboardWrite: {} },
            prefersBorder: true,
          },
        },
      },
    )
  })

  test('read the widget as one self-contained HTML document', async () => {
    const result = await harness.withAppsSupport().readResource('ui://shop/OrderCard')
    assert.equal(result.ttlMs, 0) // bundled on demand: never cached
    const contents = result.contents[0] as { mimeType: string; text: string; _meta: any }
    assert.equal(contents.mimeType, MCP_APP_MIME_TYPE)
    assert.equal(contents._meta.ui.prefersBorder, true)
    const html = contents.text
    assert.match(html, /^<!doctype html>/)
    assert.match(html, /<div id="root"><\/div>/)
    assert.match(html, /<title>Order card<\/title>/)
    assert.match(html, /ui\/initialize/)
    assert.match(html, /Loading order/)
    assert.doesNotMatch(html, /<script[^>]+src=/)
    assert.doesNotMatch(html, /<link /)
  })

  test('a widget that was not discovered fails to read with an internal error', async () => {
    const err = await harness
      .withAppsSupport()
      .readResource('ui://shop/Undiscovered')
      .then(
        () => assert.fail('expected an error'),
        (e) => e,
      )
    assert.ok(err instanceof McpHarnessError)
    assert.equal(err.error.code, -32603)
  })
})

describe('clients that do not render widgets', () => {
  test('get plain tools: no _meta.ui and no app-only tools', async () => {
    const tools = await harness.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      ['showOrder', 'ping', 'lost'],
    )
    assert.ok(tools.every((t) => t._meta === undefined))
  })

  test('do not see ui:// resources', async () => {
    assert.deepEqual(await harness.listResources(), [])
  })

  test('still get structured results from widget tools', async () => {
    const result = await harness.callTool('showOrder', { id: 'A-1' })
    assert.deepEqual(result.structuredContent, { id: 'A-1', total: 1250 })
  })
})

test('discovery advertises resources for a server whose tools link widgets', async () => {
  const result = await harness.discover()
  assert.deepEqual(result.capabilities, { tools: { listChanged: false }, resources: {} })
})

describe('widget bundler', () => {
  test('inlines CSS modules and escapes closing script tags', async () => {
    const html = await buildWidgetHtml({
      importPath: fixture('Styled.widget.tsx'),
      name: 'Styled',
      minify: true,
    })
    assert.match(html, /<style>[\s\S]*border: ?1px solid[\s\S]*<\/style>/)
    assert.equal(html.match(/<\/script>/g)?.length, 1)
    assert.match(html, /<\\\/script>/)
  })

  test('refuses a widget without a name at startup', async () => {
    const Anonymous = defineWidget(() => null)
    @tools()
    class AnonymousTools {
      @description('x')
      @mcpWidget(Anonymous)
      x() {
        return 'x'
      }
    }
    @mcpServer({ path: '/anon', tools: [AnonymousTools] })
    class AnonymousServer {}
    await assert.rejects(createMcpHarness({ servers: [AnonymousServer] }), /has no name/)
  })
})

describe('widget bridge', () => {
  /** A fake host on the other end of postMessage. */
  function fakeHost() {
    const sent: any[] = []
    let deliver: (message: unknown) => void = () => {}
    const transport: IWidgetTransport = {
      post: (message) => sent.push(message),
      listen: (listener) => {
        deliver = listener
        return () => (deliver = () => {})
      },
    }
    return { sent, transport, send: (message: unknown) => deliver(message) }
  }

  beforeEach(() => {
    const state = widgetState()
    state.toolInput.value = undefined
    state.toolInputPartial.value = undefined
    state.toolResult.value = undefined
    state.cancelled.value = undefined
    state.hostContext.value = {}
    state.connected.value = false
  })

  test('handshakes: ui/initialize, then initialized; keeps the host context', async () => {
    const host = fakeHost()
    const bridge = new WidgetBridge(host.transport)
    const connecting = bridge.connect({ name: 'OrderCard', version: '1.0.0' })

    const init = host.sent[0]
    assert.equal(init.method, 'ui/initialize')
    assert.equal(init.params.protocolVersion, MCP_APPS_PROTOCOL_VERSION)
    assert.deepEqual(init.params.appInfo, { name: 'OrderCard', version: '1.0.0' })
    assert.ok(Array.isArray(init.params.appCapabilities.availableDisplayModes))

    host.send({
      jsonrpc: '2.0',
      id: init.id,
      result: { protocolVersion: MCP_APPS_PROTOCOL_VERSION, hostContext: { theme: 'dark' } },
    })
    await connecting
    assert.deepEqual(host.sent[1], {
      jsonrpc: '2.0',
      method: 'ui/notifications/initialized',
      params: {},
    })
    assert.equal(bridge.state.connected.value, true)
    assert.equal(bridge.state.hostContext.value.theme, 'dark')
    bridge.close()
  })

  test('host notifications update the state the hooks read', () => {
    const host = fakeHost()
    const bridge = new WidgetBridge(host.transport)
    const notify = (method: string, params: unknown) =>
      host.send({ jsonrpc: '2.0', method, params })

    notify('ui/notifications/tool-input-partial', { arguments: { id: 'A' } })
    assert.deepEqual(bridge.state.toolInputPartial.value, { id: 'A' })
    notify('ui/notifications/tool-input', { arguments: { id: 'A-1' } })
    assert.deepEqual(bridge.state.toolInput.value, { id: 'A-1' })
    assert.equal(bridge.state.toolInputPartial.value, undefined)

    const result = { content: [{ type: 'text', text: '{}' }], structuredContent: { id: 'A-1' } }
    notify('ui/notifications/tool-result', result)
    assert.deepEqual(bridge.state.toolResult.value, result)

    notify('ui/notifications/host-context-changed', { displayMode: 'fullscreen' })
    notify('ui/notifications/host-context-changed', { theme: 'light' })
    assert.deepEqual(bridge.state.hostContext.value, { displayMode: 'fullscreen', theme: 'light' })

    notify('ui/notifications/tool-cancelled', { reason: 'user stopped it' })
    assert.equal(bridge.state.cancelled.value, 'user stopped it')
    bridge.close()
  })

  test('useWidget() requests go to the host and resolve with its answer', async () => {
    const host = fakeHost()
    const bridge = new WidgetBridge(host.transport)
    setWidgetBridge(bridge)
    const widget = useWidget()

    const call = widget.callTool('refreshOrder', { id: 'A-1' })
    const request = host.sent.at(-1)
    assert.equal(request.method, 'tools/call')
    assert.deepEqual(request.params, { name: 'refreshOrder', arguments: { id: 'A-1' } })
    host.send({ jsonrpc: '2.0', id: request.id, result: { content: [], structuredContent: 1 } })
    assert.deepEqual(await call, { content: [], structuredContent: 1 })

    // content is an array of blocks (MCP Apps 2026-01-26): claude.ai drops a bare object.
    const message = widget.sendMessage('hola')
    const sent = host.sent.at(-1)
    assert.deepEqual(sent.params, { role: 'user', content: [{ type: 'text', text: 'hola' }] })
    host.send({ jsonrpc: '2.0', id: sent.id, result: {} })
    await message
    const denied = widget.sendMessage('hola')
    host.send({
      jsonrpc: '2.0',
      id: host.sent.at(-1).id,
      error: { code: -32000, message: 'Denied' },
    })
    await assert.rejects(denied, /Denied/)
    // A host that refuses answers a result with isError.
    const refused = widget.sendMessage('hola')
    host.send({ jsonrpc: '2.0', id: host.sent.at(-1).id, result: { isError: true } })
    await assert.rejects(refused, /did not send the message/)

    const link = widget.openLink('https://example.com')
    assert.deepEqual(host.sent.at(-1).params, { url: 'https://example.com' })
    host.send({ jsonrpc: '2.0', id: host.sent.at(-1).id, result: { isError: true } })
    await assert.rejects(link, /did not open the link/)

    const mode = widget.requestDisplayMode('fullscreen')
    host.send({ jsonrpc: '2.0', id: host.sent.at(-1).id, result: { mode: 'inline' } })
    assert.equal(await mode, 'inline')
    bridge.close()
  })

  test('answers the host teardown request and refuses unknown ones', () => {
    const host = fakeHost()
    const bridge = new WidgetBridge(host.transport)
    host.send({ jsonrpc: '2.0', id: 'h1', method: 'ui/resource-teardown', params: { reason: 'x' } })
    assert.deepEqual(host.sent.at(-1), { jsonrpc: '2.0', id: 'h1', result: {} })
    host.send({ jsonrpc: '2.0', id: 'h2', method: 'ui/unknown', params: {} })
    assert.equal(host.sent.at(-1).error.code, -32601)
    bridge.close()
  })
})
