import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test, { after, before, beforeEach, describe } from 'node:test'

import { description } from '@/core/description'
import { isNumber, isString } from '@/core/validation'
import { toolOptions, tools } from '@/feature/tool'
import { createMcpHarness, createWidgetPreview, McpHarness, McpHarnessError } from '@/testing'
import { defineWidget, MCP_APP_MIME_TYPE, MCP_APPS_PROTOCOL_VERSION, mcpServer, mcpWidget } from '.'
import {
  type IWidgetTransport,
  setWidgetBridge,
  useWidget,
  WidgetBridge,
  widgetState,
} from './app/bridge'
import { buildWidgetHtml } from './app/WidgetBundler'
import { viewTips } from './McpWidgets'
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
    const uri = (byName.showOrder!._meta as any).ui.resourceUri
    assert.match(uri, /^ui:\/\/shop\/OrderCard\?v=[0-9a-f]{12}$/)
    assert.deepEqual(byName.showOrder!._meta, { ui: { resourceUri: uri } })
    assert.deepEqual(byName.refreshOrder!._meta, {
      ui: { resourceUri: uri, visibility: ['app'] },
    })
    assert.equal(byName.ping!._meta, undefined)
  })

  test('a view URI carries the hash of its HTML; any version reads the current one', async () => {
    const apps = harness.withAppsSupport()
    const [first] = (await apps.listTools()).filter((t) => t.name === 'showOrder')
    const uri = (first!._meta as any).ui.resourceUri as string
    const [again] = (await apps.listTools()).filter((t) => t.name === 'showOrder')
    assert.equal((again!._meta as any).ui.resourceUri, uri) // same HTML, same URI
    const listed = await apps.listResources()
    assert.ok(listed.some((r) => r.uri === uri))

    const current = await apps.readResource(uri)
    assert.equal(current.contents[0]!.uri, uri)
    const old = await apps.readResource('ui://shop/OrderCard?v=000000000000')
    const plain = await apps.readResource('ui://shop/OrderCard')
    const text = (r: typeof current) => (r.contents[0] as { text: string }).text
    assert.equal(text(old), text(current))
    assert.equal(text(plain), text(current))
    // A widget that cannot be bundled is listed without a version.
    const lost = (await apps.listTools()).find((t) => t.name === 'lost')
    assert.equal((lost!._meta as any).ui.resourceUri, 'ui://shop/Undiscovered')
  })

  test('list the ui:// resource with its sandbox settings', async () => {
    const resources = await harness.withAppsSupport().listResources()
    const card = resources.find((r) => r.uri.startsWith('ui://shop/OrderCard?v='))
    assert.deepEqual(card, {
      uri: card!.uri,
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
    })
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

describe('live views', () => {
  @tools()
  class TrackingTools {
    @description('Track an order')
    @toolOptions({ readOnly: true, returns: OrderView })
    @mcpWidget(OrderCard, { live: { everyMs: 3_000 } })
    trackOrder(args: OrderArgs) {
      return { id: args.id, total: 1250 }
    }
  }

  @mcpServer({ name: 'tracking', tools: [TrackingTools] })
  class TrackingServer {}

  const timing = { everyMs: 3_000, slowEveryMs: 10_000, slowAfterMs: 300_000, maxFailures: 5 }

  test('the tool announces it, and each result says how to call it again', async () => {
    const live = await createMcpHarness({
      servers: [TrackingServer],
      widgetFiles: [fixture('OrderCard.widget.tsx')],
    })
    try {
      const [tool] = await live.withAppsSupport().listTools()
      assert.match((tool!._meta as any).ui.resourceUri, /^ui:\/\/tracking\/OrderCard\?v=/)
      assert.deepEqual((tool!._meta as any)['dev.wabot/live'], timing)
      const result = await live.withAppsSupport().callTool('trackOrder', { id: 'A-1' })
      assert.deepEqual((result._meta as any)['dev.wabot/live'], {
        ...timing,
        tool: 'trackOrder',
        arguments: { id: 'A-1' },
      })
      const [plain] = await live.listTools()
      assert.equal(plain!._meta, undefined)
    } finally {
      await live.close()
    }
  })

  test('refuses a live view on a tool that changes things', async () => {
    @tools()
    class ChangingTools {
      @description('Change an order')
      @toolOptions({ returns: OrderView })
      @mcpWidget(OrderCard, { live: true })
      changeOrder(args: OrderArgs) {
        return { id: args.id, total: 1 }
      }
    }
    @mcpServer({ path: '/changing', tools: [ChangingTools] })
    class ChangingServer {}
    await assert.rejects(
      createMcpHarness({ servers: [ChangingServer] }),
      /must only read — add @toolOptions\(\{ readOnly: true \}\)/,
    )
  })

  test('refuses a live view the view cannot call, or one that asks too often', () => {
    assert.throws(() => {
      class Hidden {
        @mcpWidget(OrderCard, { live: true, visibility: ['model'] })
        show() {}
      }
      return Hidden
    }, /visibility must include 'app'/)
    assert.throws(() => {
      class Eager {
        @mcpWidget(OrderCard, { live: { everyMs: 200 } })
        show() {}
      }
      return Eager
    }, /live.everyMs must be at least 1000 ms/)
  })

  test('tips for the building agent when a view opens from several tools the model calls', () => {
    const openers = new Map([
      ['FormPreview', ['createForm', 'styleForm', 'showForm']],
      ['OrderCard', ['showOrder']],
    ])
    const [tip, ...rest] = viewTips(openers, new Set())
    assert.equal(rest.length, 0)
    assert.match(tip!, /Widget 'FormPreview' opens from 3 tools the model can call/)
    assert.match(tip!, /@mcpWidget\(FormPreview, \{ live: true \}\)/)
    const [withLive] = viewTips(openers, new Set(['showForm']))
    assert.match(withLive!, /keep it only on showForm \(live\)/)
  })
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
    state.liveActive.value = false
    state.liveChangedAt.value = undefined
  })

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  /** The next `tools/call` the view sends, once it shows up. */
  async function nextCall(host: ReturnType<typeof fakeHost>, after: number) {
    for (let i = 0; i < 100; i++) {
      const call = host.sent.slice(after).find((m) => m.method === 'tools/call')
      if (call) return call
      await sleep(5)
    }
    assert.fail('the view did not call its tool again')
  }

  const liveTiming = { everyMs: 10, slowEveryMs: 10, slowAfterMs: 60_000, maxFailures: 2 }

  test('a live view calls its tool again and takes the result only when it changed', async () => {
    const host = fakeHost()
    const bridge = new WidgetBridge(host.transport)
    const live = { ...liveTiming, tool: 'trackOrder', arguments: { id: 'A-1' } }
    const first = {
      content: [],
      structuredContent: { total: 1 },
      _meta: { 'dev.wabot/live': live },
    }
    host.send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: first })
    assert.equal(bridge.state.liveActive.value, true)

    let call = await nextCall(host, 0)
    assert.deepEqual(call.params, { name: 'trackOrder', arguments: { id: 'A-1' } })
    host.send({
      jsonrpc: '2.0',
      id: call.id,
      result: { content: [], structuredContent: { total: 1 } },
    })
    let seen = host.sent.length
    call = await nextCall(host, seen)
    assert.equal(bridge.state.toolResult.value, first)
    assert.equal(bridge.state.liveChangedAt.value, undefined)

    host.send({
      jsonrpc: '2.0',
      id: call.id,
      result: { content: [], structuredContent: { total: 2 } },
    })
    seen = host.sent.length
    call = await nextCall(host, seen)
    assert.deepEqual(bridge.state.toolResult.value?.structuredContent, { total: 2 })
    assert.equal(typeof bridge.state.liveChangedAt.value, 'number')

    // Two failures in a row (maxFailures): it stops asking.
    host.send({ jsonrpc: '2.0', id: call.id, result: { content: [], isError: true } })
    seen = host.sent.length
    call = await nextCall(host, seen)
    host.send({ jsonrpc: '2.0', id: call.id, error: { code: -32000, message: 'gone' } })
    await sleep(40)
    assert.equal(bridge.state.liveActive.value, false)
    assert.equal(host.sent.slice(seen + 1).filter((m) => m.method === 'tools/call').length, 0)
    bridge.close()
  })

  test('a live view stops on teardown; a plain one never starts', async () => {
    const host = fakeHost()
    const bridge = new WidgetBridge(host.transport)
    host.send({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { content: [], structuredContent: { total: 1 } },
    })
    assert.equal(bridge.state.liveActive.value, false)

    // Without the result's _meta: the tool's _meta from the host context, and the tool input.
    host.send({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: {
        toolInfo: { tool: { name: 'trackOrder', _meta: { 'dev.wabot/live': liveTiming } } },
      },
    })
    host.send({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-input',
      params: { arguments: { id: 'B-2' } },
    })
    host.send({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { content: [], structuredContent: { total: 1 } },
    })
    const call = await nextCall(host, 0)
    assert.deepEqual(call.params, { name: 'trackOrder', arguments: { id: 'B-2' } })

    host.send({ jsonrpc: '2.0', id: 'h1', method: 'ui/resource-teardown', params: {} })
    assert.equal(bridge.state.liveActive.value, false)
    const seen = host.sent.length
    host.send({
      jsonrpc: '2.0',
      id: call.id,
      result: { content: [], structuredContent: { total: 9 } },
    })
    await sleep(40)
    assert.equal(host.sent.slice(seen).filter((m) => m.method === 'tools/call').length, 0)
    assert.deepEqual(bridge.state.toolResult.value?.structuredContent, { total: 1 })
    bridge.close()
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

describe('createWidgetPreview', () => {
  test('a page that plays the host: the view, its input and its result', async () => {
    const preview = await createWidgetPreview(harness.withAppsSupport(), {
      tool: 'showOrder',
      arguments: { id: 'A-1' },
      hostContext: { theme: 'dark' },
    })
    assert.deepEqual(preview.result.structuredContent, { id: 'A-1', total: 1250 })
    assert.match(preview.widgetHtml, /<script/)
    const data = JSON.parse(
      preview.html.match(
        /<script type="application\/json" id="preview-data">(.*?)<\/script>/s,
      )![1]!,
    )
    assert.equal(data.widgetHtml, preview.widgetHtml)
    assert.deepEqual(data.arguments, { id: 'A-1' })
    assert.equal(data.hostContext.theme, 'dark')
    assert.equal(data.protocolVersion, MCP_APPS_PROTOCOL_VERSION)
    assert.equal(
      preview.html.match(/<\/script>/g)!.length,
      2,
      "the view's own </script> never closes the page's",
    )
  })

  test('a given result is shown without calling the tool', async () => {
    const preview = await createWidgetPreview(harness.withAppsSupport(), {
      tool: 'showOrder',
      result: { content: [], structuredContent: { id: 'X', total: 1 } },
    })
    assert.deepEqual(preview.result.structuredContent, { id: 'X', total: 1 })
  })

  test('a tool without a view, or a client without apps, says what to check', async () => {
    await assert.rejects(
      createWidgetPreview(harness.withAppsSupport(), { tool: 'ping' }),
      /'ping' has no view/,
    )
    await assert.rejects(createWidgetPreview(harness, { tool: 'showOrder' }), /withAppsSupport/)
  })
})
