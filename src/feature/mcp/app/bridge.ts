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
import { type IMcpHostContext, MCP_APPS_PROTOCOL_VERSION, type McpDisplayMode } from './appProtocol'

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

/** The JSON-RPC connection from the view to its host. */
export class WidgetBridge {
  private nextId = 1
  private readonly pending = new Map<number, IPending>()
  private readonly stop: () => void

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

  /** Requests the host sends the view. */
  private answer(id: unknown, method: string): void {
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
      case 'ui/notifications/tool-result':
        state.toolResult.value = params as IWidgetToolResult
        break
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
