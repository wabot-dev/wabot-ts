// In-iframe side of MCP Apps: talks JSON-RPC 2.0 over postMessage with the
// host that renders the widget, and keeps what the host sent (tool input,
// tool result, host context) in signals the widget hooks read. Bundled into
// every widget; must stay free of Node APIs and of server-side framework code.
import { signal, type Signal } from '@preact/signals'
import {
  type IMcpCallToolResult,
  type IMcpContentBlock,
  type IMcpReadResourceResult,
} from '../protocol'
import {
  type IMcpHostContext,
  type IMcpLiveConfig,
  MCP_APPS_PROTOCOL_VERSION,
  MCP_LIVE_DEFAULTS,
  MCP_LIVE_META_KEY,
  type McpDisplayMode,
} from './appProtocol'

/** The tool result the host hands the view (`structuredContent` is never shown to the model). */
export interface IWidgetToolResult<S = unknown> {
  content: IMcpContentBlock[]
  structuredContent?: S
  isError?: boolean
  _meta?: Record<string, unknown>
}

/** Moves JSON-RPC messages between the view and the host. */
export interface IWidgetTransport {
  post(message: unknown): void
  /** Subscribe to messages from the host; returns the unsubscribe function. */
  listen(listener: (message: unknown) => void): () => void
}

export interface IWidgetState {
  /** Complete tool arguments (`ui/notifications/tool-input`). */
  toolInput: Signal<Record<string, unknown> | undefined>
  /** Best-effort arguments while the model is still writing them. */
  toolInputPartial: Signal<Record<string, unknown> | undefined>
  toolResult: Signal<IWidgetToolResult | undefined>
  /** Reason, once the host reports the tool call was cancelled. */
  cancelled: Signal<string | undefined>
  hostContext: Signal<IMcpHostContext>
  /** True after the handshake with the host completed. */
  connected: Signal<boolean>
  /** True while a live view keeps its result current. */
  liveActive: Signal<boolean>
  /** When the live refresh last brought a different result (epoch ms). */
  liveChangedAt: Signal<number | undefined>
}

interface IGlobalBridge {
  state: IWidgetState
  bridge?: WidgetBridge
}

const GLOBAL_KEY = Symbol.for('wabot.mcp.widget.bridge')

/**
 * One state per page, kept on `globalThis` so the hooks and the runtime agree
 * even if the bundle ended up with two copies of this module.
 */
function global(): IGlobalBridge {
  const holder = globalThis as unknown as Record<symbol, IGlobalBridge | undefined>
  let value = holder[GLOBAL_KEY]
  if (!value) {
    value = {
      state: {
        toolInput: signal(undefined),
        toolInputPartial: signal(undefined),
        toolResult: signal(undefined),
        cancelled: signal(undefined),
        hostContext: signal({}),
        connected: signal(false),
        liveActive: signal(false),
        liveChangedAt: signal(undefined),
      },
    }
    holder[GLOBAL_KEY] = value
  }
  return value
}

export function widgetState(): IWidgetState {
  return global().state
}

/** Error answered by the host to a view request. */
export class WidgetRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
    this.name = 'WidgetRequestError'
  }
}

interface IPending {
  resolve: (value: any) => void
  reject: (error: Error) => void
}

export interface IWidgetAppInfo {
  name: string
  version: string
}

/** A tool call the host never answered counts as a failure after this long. */
const LIVE_CALL_TIMEOUT_MS = 15_000

function isPageVisible(): boolean {
  const doc = (globalThis as { document?: { visibilityState?: string } }).document
  return !doc || doc.visibilityState !== 'hidden'
}

function fingerprint(result: IWidgetToolResult): string {
  return JSON.stringify(result.structuredContent ?? result.content ?? null)
}

/** How to call the view's tool again: from the result, or from the host context and tool input. */
function liveConfig(result: IWidgetToolResult, state: IWidgetState): IMcpLiveConfig | undefined {
  if (result.isError) return undefined
  const fromResult = result._meta?.[MCP_LIVE_META_KEY] as IMcpLiveConfig | undefined
  if (fromResult && typeof fromResult.tool === 'string') {
    return { ...MCP_LIVE_DEFAULTS, ...fromResult }
  }
  const tool = state.hostContext.value.toolInfo?.tool
  const timing = (tool?._meta as Record<string, unknown> | undefined)?.[MCP_LIVE_META_KEY]
  if (tool?.name && timing && typeof timing === 'object') {
    return {
      ...MCP_LIVE_DEFAULTS,
      ...(timing as object),
      tool: tool.name,
      arguments: state.toolInput.value ?? {},
    }
  }
  return undefined
}

/**
 * Keeps a live view's result current (`@mcpWidget(…, { live })`): calls the
 * same tool again through the host and replaces the result when it changed.
 * Fast while things change, slower after a quiet while, paused while the page
 * is hidden, stopped after a few failures in a row.
 */
class LiveRefresh {
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private failures = 0
  private lastChange = Date.now()
  private current: string
  private readonly onVisibility = () => {
    if (isPageVisible()) this.schedule(0)
  }

  constructor(
    private readonly bridge: WidgetBridge,
    private readonly config: IMcpLiveConfig,
    result: IWidgetToolResult,
  ) {
    this.current = fingerprint(result)
    const doc = (globalThis as { document?: EventTarget }).document
    doc?.addEventListener?.('visibilitychange', this.onVisibility)
    bridge.state.liveActive.value = true
    this.schedule(config.everyMs)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.timer)
    const doc = (globalThis as { document?: EventTarget }).document
    doc?.removeEventListener?.('visibilitychange', this.onVisibility)
    this.bridge.state.liveActive.value = false
  }

  private schedule(ms: number): void {
    if (this.stopped) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.tick(), ms)
  }

  private callTool(): Promise<IWidgetToolResult | undefined> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('timeout')), LIVE_CALL_TIMEOUT_MS)
      this.bridge
        .request('tools/call', { name: this.config.tool, arguments: this.config.arguments ?? {} })
        .then(
          (result) => {
            clearTimeout(timeout)
            resolve(result)
          },
          (err) => {
            clearTimeout(timeout)
            reject(err)
          },
        )
    })
  }

  private async tick(): Promise<void> {
    // Hidden: wait for the page to show again (onVisibility).
    if (this.stopped || !isPageVisible()) return
    try {
      const result = await this.callTool()
      if (this.stopped) return
      if (!result || result.isError) throw new Error('refresh failed')
      this.failures = 0
      const print = fingerprint(result)
      if (print !== this.current) {
        this.current = print
        this.lastChange = Date.now()
        this.bridge.state.toolResult.value = result
        this.bridge.state.liveChangedAt.value = this.lastChange
      }
    } catch {
      if (this.stopped) return
      if (++this.failures >= this.config.maxFailures) return this.stop()
    }
    const quiet = Date.now() - this.lastChange >= this.config.slowAfterMs
    this.schedule(quiet ? this.config.slowEveryMs : this.config.everyMs)
  }
}

/** The JSON-RPC connection from the view to its host. */
export class WidgetBridge {
  private nextId = 1
  private readonly pending = new Map<number, IPending>()
  private readonly stop: () => void
  private live: LiveRefresh | undefined

  constructor(
    private readonly transport: IWidgetTransport,
    readonly state: IWidgetState = widgetState(),
  ) {
    this.stop = transport.listen((message) => this.receive(message))
  }

  /**
   * Handshake: `ui/initialize`, then `ui/notifications/initialized`. The host
   * sends nothing (tool input, result) before the second one.
   */
  async connect(
    appInfo: IWidgetAppInfo,
    displayModes: McpDisplayMode[] = ['inline', 'fullscreen', 'pip'],
  ): Promise<void> {
    const result = await this.request('ui/initialize', {
      protocolVersion: MCP_APPS_PROTOCOL_VERSION,
      appInfo,
      appCapabilities: { availableDisplayModes: displayModes },
    })
    this.state.hostContext.value = { ...(result?.hostContext ?? {}) }
    this.notify('ui/notifications/initialized', {})
    this.state.connected.value = true
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.transport.post({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this.transport.post({ jsonrpc: '2.0', method, params })
  }

  close(): void {
    this.stopLive()
    this.stop()
    for (const { reject } of this.pending.values()) {
      reject(new WidgetRequestError(-32000, 'Widget bridge closed'))
    }
    this.pending.clear()
  }

  private receive(raw: unknown): void {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as {
      jsonrpc?: unknown
      id?: unknown
      method?: unknown
      params?: any
      result?: unknown
      error?: { code: number; message: string; data?: unknown }
    }
    if (message.jsonrpc !== '2.0') return

    if (typeof message.method === 'string') {
      if (message.id !== undefined) {
        this.answer(message.id, message.method)
      } else {
        this.onNotification(message.method, message.params ?? {})
      }
      return
    }

    const pending = typeof message.id === 'number' ? this.pending.get(message.id) : undefined
    if (!pending) return
    this.pending.delete(message.id as number)
    if (message.error) {
      pending.reject(
        new WidgetRequestError(message.error.code, message.error.message, message.error.data),
      )
    } else {
      pending.resolve(message.result)
    }
  }

  private stopLive(): void {
    this.live?.stop()
    this.live = undefined
  }

  /** Requests the host sends the view. */
  private answer(id: unknown, method: string): void {
    if (method === 'ui/resource-teardown') this.stopLive()
    if (method === 'ui/resource-teardown' || method === 'ping') {
      this.transport.post({ jsonrpc: '2.0', id, result: {} })
      return
    }
    this.transport.post({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    })
  }

  private onNotification(method: string, params: any): void {
    const state = this.state
    switch (method) {
      case 'ui/notifications/tool-input':
        state.toolInput.value = params.arguments ?? {}
        state.toolInputPartial.value = undefined
        break
      case 'ui/notifications/tool-input-partial':
        if (state.toolInput.value === undefined) {
          state.toolInputPartial.value = params.arguments ?? {}
        }
        break
      case 'ui/notifications/tool-result': {
        const result = params as IWidgetToolResult
        state.toolResult.value = result
        state.liveChangedAt.value = undefined
        this.stopLive()
        const config = liveConfig(result, state)
        if (config) this.live = new LiveRefresh(this, config, result)
        break
      }
      case 'ui/notifications/tool-cancelled':
        state.cancelled.value = typeof params.reason === 'string' ? params.reason : 'cancelled'
        break
      case 'ui/notifications/host-context-changed':
        state.hostContext.value = { ...state.hostContext.value, ...params }
        break
    }
  }
}

/** Register the page's bridge (done once by the widget runtime). */
export function setWidgetBridge(bridge: WidgetBridge): void {
  global().bridge = bridge
}

function requireBridge(): WidgetBridge {
  const bridge = global().bridge
  if (!bridge) {
    throw new Error('The widget is not connected to an MCP host')
  }
  return bridge
}

// ---------------------------------------------------------------------------
// Hooks. They read signals, so a component re-renders when the host sends
// new data.

/** The tool's arguments once the host sent them; undefined until then. */
export function useToolInput<T = Record<string, unknown>>(): T | undefined {
  return widgetState().toolInput.value as T | undefined
}

/** Arguments while the model is still streaming them (best effort, for previews only). */
export function useToolInputPartial<T = Record<string, unknown>>(): Partial<T> | undefined {
  return widgetState().toolInputPartial.value as Partial<T> | undefined
}

/**
 * The tool result once the call finished; undefined while it runs. With
 * `@toolOptions({ returns })`, `structuredContent` holds the typed value.
 */
export function useToolResult<S = unknown>(): IWidgetToolResult<S> | undefined {
  return widgetState().toolResult.value as IWidgetToolResult<S> | undefined
}

/** The cancellation reason if the host cancelled the tool call. */
export function useToolCancelled(): string | undefined {
  return widgetState().cancelled.value
}

/**
 * Whether the view keeps its result current (`@mcpWidget(…, { live: true })`),
 * and when a refresh last brought a change — e.g. to flash "Updated".
 * `useToolResult()` already returns the latest result.
 */
export function useLiveRefresh(): { active: boolean; changedAt: number | undefined } {
  const state = widgetState()
  return { active: state.liveActive.value, changedAt: state.liveChangedAt.value }
}

/** Theme, display mode, locale, container size and the rest of the host context. */
export function useHostContext(): IMcpHostContext {
  return widgetState().hostContext.value
}

export interface IWidgetApi {
  /** Whether the handshake with the host completed. */
  readonly connected: boolean
  /** Call a tool of the same MCP server (its visibility must include `app`). */
  callTool<S = unknown>(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<IMcpCallToolResult & { structuredContent?: S }>
  /** Read a resource of the same MCP server. */
  readResource(uri: string): Promise<IMcpReadResourceResult>
  /**
   * Post a message to the conversation as the user. The host may ask for
   * consent; rejects if it refuses or cannot deliver it.
   */
  sendMessage(text: string): Promise<void>
  /**
   * Tell the model what the view shows now (selection, filters, …). Each
   * call replaces the previous context; the host passes it to the model on
   * a later turn.
   */
  updateModelContext(context: {
    content?: IMcpContentBlock[]
    structuredContent?: Record<string, unknown>
  }): Promise<void>
  /** Open a URL in the user's browser; rejects if the host refuses. */
  openLink(url: string): Promise<void>
  /** Ask for another display mode; resolves with the mode the host actually set. */
  requestDisplayMode(mode: McpDisplayMode): Promise<McpDisplayMode>
}

const api: IWidgetApi = {
  get connected() {
    return widgetState().connected.value
  },
  callTool: (name, args = {}) => requireBridge().request('tools/call', { name, arguments: args }),
  readResource: (uri) => requireBridge().request('resources/read', { uri }),
  sendMessage: async (text) => {
    const result = await requireBridge().request('ui/message', {
      role: 'user',
      content: [{ type: 'text', text }],
    })
    if (result?.isError) throw new WidgetRequestError(-32000, 'The host did not send the message')
  },
  updateModelContext: async (context) => {
    await requireBridge().request('ui/update-model-context', context)
  },
  openLink: async (url) => {
    const result = await requireBridge().request('ui/open-link', { url })
    if (result?.isError) throw new WidgetRequestError(-32000, 'The host did not open the link')
  },
  requestDisplayMode: async (mode) => {
    const result = await requireBridge().request('ui/request-display-mode', { mode })
    return (result?.mode ?? mode) as McpDisplayMode
  },
}

/** Actions the view can ask of its host: call tools, send messages, open links, … */
export function useWidget(): IWidgetApi {
  // Reading the signal subscribes the component, so `connected` stays current.
  void widgetState().connected.value
  return api
}
