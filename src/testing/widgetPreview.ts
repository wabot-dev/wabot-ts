import { MCP_APPS_PROTOCOL_VERSION, type IMcpHostContext } from '@/feature/mcp/app/appProtocol'
import type {
  IMcpCallToolResult,
  IMcpContentBlock,
  IMcpReadResourceResult,
  IMcpTool,
} from '@/feature/mcp/protocol'

/** What a preview needs from an MCP client: the harness's, with `withAppsSupport()`. */
export interface IWidgetPreviewClient {
  listTools(): Promise<IMcpTool[]>
  callTool(name: string, args?: Record<string, unknown>): Promise<IMcpCallToolResult>
  readResource(uri: string): Promise<IMcpReadResourceResult>
}

export interface IWidgetPreviewOptions {
  /** The tool whose view to show. */
  tool: string
  /** The arguments the tool is called with (and the view receives as its input). */
  arguments?: Record<string, unknown>
  /**
   * A result to show instead of calling the tool: `structuredContent` and
   * `content`, as the tool would return them.
   */
  result?: IWidgetPreviewResult
  /**
   * What the host tells the view about itself. Defaults: light theme, inline,
   * `es-CO`, the machine's time zone.
   */
  hostContext?: IMcpHostContext
}

/** A tool result, as a view receives it. */
export interface IWidgetPreviewResult {
  content?: IMcpContentBlock[]
  structuredContent?: unknown
  isError?: boolean
  _meta?: Record<string, unknown>
}

export interface IWidgetPreview {
  /** A page to open in a browser: the view inside a host that speaks MCP Apps. */
  html: string
  /** The result the view gets. */
  result: IWidgetPreviewResult
  /** The view's own HTML, as the server serves it. */
  widgetHtml: string
}

/**
 * See a tool's view without an MCP client: call the tool (or take a given
 * result), read its view as a host would, and wrap both in a page that plays
 * the host. Write `html` to a file and open it: the view gets the handshake,
 * the input and the result, as in claude.ai.
 *
 * In the page, a toolbar switches theme and display mode; what the view asks
 * the host (send a message, open a link, call a tool) is listed below it. A
 * call to the same tool (a live view) gets the same result again; any other
 * tool is not available in a preview.
 *
 * ```typescript
 * const preview = await createWidgetPreview(harness.withAppsSupport(), {
 *   tool: 'showOrder',
 *   arguments: { id: 'A-1' },
 * })
 * writeFileSync('order-preview.html', preview.html)
 * ```
 */
export async function createWidgetPreview(
  client: IWidgetPreviewClient,
  options: IWidgetPreviewOptions,
): Promise<IWidgetPreview> {
  const tools = await client.listTools()
  const tool = tools.find((t) => t.name === options.tool)
  if (!tool) {
    throw new Error(`createWidgetPreview: no tool '${options.tool}' (listed: ${names(tools)})`)
  }
  const uri = (tool._meta as { ui?: { resourceUri?: unknown } } | undefined)?.ui?.resourceUri
  if (typeof uri !== 'string') {
    throw new Error(
      `createWidgetPreview: '${options.tool}' has no view. Is it an @mcpWidget tool, and does ` +
        'the client come from withAppsSupport()?',
    )
  }
  const resource = await client.readResource(uri)
  const content = resource.contents.find((c) => 'text' in c && typeof c.text === 'string') as
    { text: string } | undefined
  if (!content) throw new Error(`createWidgetPreview: ${uri} has no HTML`)

  const args = options.arguments ?? {}
  const result: IWidgetPreviewResult = options.result ?? (await client.callTool(options.tool, args))
  const hostContext: IMcpHostContext = {
    theme: 'light',
    displayMode: 'inline',
    availableDisplayModes: ['inline', 'fullscreen', 'pip'],
    locale: 'es-CO',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    platform: 'web',
    toolInfo: { id: 'preview', tool: { name: options.tool } },
    ...options.hostContext,
  }
  const data = {
    tool: options.tool,
    arguments: args,
    result,
    hostContext,
    widgetHtml: content.text,
    protocolVersion: MCP_APPS_PROTOCOL_VERSION,
  }
  return { html: previewPage(options.tool, data), result, widgetHtml: content.text }
}

function names(tools: IMcpTool[]): string {
  return tools.map((t) => t.name).join(', ') || 'none'
}

/** JSON safe inside a `<script>`: `<` can never close it. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
}

function previewPage(tool: string, data: Record<string, unknown>): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(tool)} — widget preview</title>
<style>
  body { margin: 0; font: 14px system-ui, sans-serif; background: #f4f4f5; color: #18181b; }
  body.dark { background: #18181b; color: #e4e4e7; }
  header { display: flex; gap: 12px; align-items: center; padding: 10px 16px; border-bottom: 1px solid #d4d4d8; }
  header strong { margin-right: auto; }
  main { padding: 16px; display: grid; gap: 16px; }
  #frame { width: 100%; max-width: 760px; height: 480px; border: 1px solid #d4d4d8; border-radius: 12px; background: white; }
  body.dark #frame { background: #27272a; border-color: #3f3f46; }
  body.fullscreen #frame { max-width: none; height: calc(100vh - 140px); }
  #log { max-width: 760px; font: 12px ui-monospace, monospace; white-space: pre-wrap; margin: 0; }
  #log:empty::before { content: 'What the view asks the host shows up here.'; opacity: .6; }
</style>
</head>
<body>
<header>
  <strong>${escapeHtml(tool)}</strong>
  <label>Theme <select id="theme"><option>light</option><option>dark</option></select></label>
  <label>Mode <select id="mode"><option>inline</option><option>fullscreen</option><option>pip</option></select></label>
</header>
<main>
  <iframe id="frame" sandbox="allow-scripts allow-forms allow-popups" title="${escapeHtml(tool)}"></iframe>
  <pre id="log"></pre>
</main>
<script type="application/json" id="preview-data">${scriptJson(data)}</script>
<script>
(() => {
  const data = JSON.parse(document.getElementById('preview-data').textContent)
  const frame = document.getElementById('frame')
  const log = document.getElementById('log')
  const context = data.hostContext
  let initialized = false

  const post = (message) => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...message }, '*')
  const note = (text, detail) => {
    log.textContent += text + (detail === undefined ? '' : ' ' + JSON.stringify(detail)) + '\\n'
  }
  const changeContext = (changes) => {
    Object.assign(context, changes)
    document.body.className = [context.theme, context.displayMode].join(' ')
    if (initialized) post({ method: 'ui/notifications/host-context-changed', params: changes })
  }

  document.getElementById('theme').value = context.theme
  document.getElementById('mode').value = context.displayMode
  document.getElementById('theme').onchange = (e) => changeContext({ theme: e.target.value })
  document.getElementById('mode').onchange = (e) => changeContext({ displayMode: e.target.value })
  changeContext({})

  window.addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow) return
    const message = event.data
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return
    const { id, method, params = {} } = message
    const reply = (result) => post({ id, result })
    const refuse = (text) => post({ id, error: { code: -32601, message: text } })

    switch (method) {
      case 'ui/initialize':
        return reply({
          protocolVersion: data.protocolVersion,
          hostInfo: { name: 'wabot-widget-preview', version: '1.0.0' },
          hostCapabilities: { openLinks: {}, serverTools: {}, logging: {} },
          hostContext: context,
        })
      case 'ui/notifications/initialized':
        initialized = true
        post({ method: 'ui/notifications/tool-input', params: { arguments: data.arguments } })
        post({ method: 'ui/notifications/tool-result', params: data.result })
        return
      case 'tools/call':
        note('tools/call ' + params.name, params.arguments)
        if (params.name === data.tool) return reply(data.result)
        return refuse('Not available in a preview: ' + params.name)
      case 'ui/request-display-mode':
        document.getElementById('mode').value = params.mode
        changeContext({ displayMode: params.mode })
        return reply({ mode: params.mode })
      case 'ui/open-link':
      case 'ui/message':
      case 'ui/update-model-context':
      case 'notifications/message':
        note(method, params)
        if (id !== undefined) reply({})
        return
      case 'ui/notifications/size-changed':
        if (params.height) frame.style.height = Math.max(120, params.height) + 'px'
        return
      default:
        if (id !== undefined) refuse('Method not found: ' + method)
    }
  })

  frame.srcdoc = data.widgetHtml
})()
</script>
</body>
</html>
`
}
