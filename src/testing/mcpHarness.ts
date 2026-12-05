import { Server } from 'node:http'

import { JwtConfig } from '@/addon/auth'
import { IConstructor } from '@/core/generics'
import { container, Container, DependencyContainer } from '@/core/injection'
import { ExpressProvider } from '@/feature/express'
import { HttpServerProvider } from '@/feature/http'
import {
  IMcpCallToolResult,
  IMcpCompleteResult,
  IMcpCompletion,
  IMcpCompletionRef,
  IMcpDiscoverResult,
  IMcpElicitResult,
  IMcpGetPromptResult,
  IMcpImplementation,
  IMcpInputRequest,
  IMcpInputRequiredResult,
  IMcpListenFilter,
  IMcpJsonRpcError,
  IMcpListPromptsResult,
  IMcpListResourcesResult,
  IMcpListResourceTemplatesResult,
  IMcpListToolsResult,
  IMcpPrompt,
  IMcpReadResourceResult,
  IMcpResource,
  IMcpResourceTemplate,
  IMcpTool,
  MCP_META,
  MCP_PROTOCOL_VERSION,
  MCP_APP_MIME_TYPE,
  MCP_UI_EXTENSION,
  type McpElicitationMode,
  McpServerMetadataStore,
  discoverWidgets,
  registerMcpServers,
} from '@/feature/mcp'

import { ITestJwtOptions, setupTestJwt, TestJwt } from './auth'
import { registerTestDefaults } from './testDefaults'

export interface IMcpHarnessOptions {
  /** `@mcpServer` classes to mount. */
  servers: IConstructor<any>[]
  /** Extra DI registrations visible to middlewares and tools: [token, instance]. */
  register?: [any, any][]
  /** Enable JWT support: registers a test JwtConfig so @jwtGuard works. */
  jwt?: boolean | ITestJwtOptions
  /** Client identity sent in every request's `_meta`. */
  clientInfo?: IMcpImplementation
  /** Client capabilities sent by default. Default `{}`; see `withAppsSupport()`. */
  clientCapabilities?: Record<string, unknown>
  /**
   * `*.widget.tsx` files to discover, so `resources/read` of their `ui://`
   * resource bundles the real widget (the runner discovers them by itself).
   */
  widgetFiles?: string[]
}

export interface IMcpRequestOptions {
  /** Extra HTTP headers; they override the ones the harness computes. */
  headers?: Record<string, string>
  /** Extra `_meta` fields, merged over the required ones. */
  meta?: Record<string, unknown>
  /** `clientCapabilities` to declare. Defaults to `{}`. */
  clientCapabilities?: Record<string, unknown>
  /** Endpoint path, when several servers are mounted. Defaults to the first server's. */
  path?: string
  /** JSON-RPC id. Defaults to an incrementing number. */
  id?: string | number
}

export interface IMcpRawOptions {
  headers?: Record<string, string>
  path?: string
  /** HTTP method. Defaults to POST. */
  method?: string
}

export interface IMcpResponse {
  status: number
  /** The JSON-RPC response (the final event when the server streamed SSE). */
  body: any
  headers: Headers
  /** Notifications the server streamed before the response (SSE only). */
  notifications: any[]
}

/** Thrown by the typed helpers (`listTools`, `callTool`, …) on a JSON-RPC error. */
export class McpHarnessError extends Error {
  constructor(
    readonly status: number,
    readonly error: IMcpJsonRpcError,
  ) {
    super(`MCP error ${error.code} (HTTP ${status}): ${error.message}`)
    this.name = 'McpHarnessError'
  }
}

/**
 * Thrown by `callTool`, `getPrompt` and `readResource` when the server asks
 * for input and the client has no handler (see `withElicitation`).
 */
export class McpHarnessInputRequired extends Error {
  constructor(readonly result: IMcpInputRequiredResult) {
    super(`The server asked for input: ${Object.keys(result.inputRequests ?? {}).join(', ')}`)
    this.name = 'McpHarnessInputRequired'
  }
}

/** Plays the user: answers an input request the way a client would after showing it. */
export type McpInputHandler = (
  request: IMcpInputRequest,
  key: string,
) => IMcpElicitResult | Promise<IMcpElicitResult>

/** An input request the server sent, as `withElicitation` clients record them. */
export interface IMcpAskedInput {
  key: string
  request: IMcpInputRequest
}

/**
 * An open `subscriptions/listen` stream (from `client.listen`). Read what
 * arrived in `notifications`, or wait for the next one with `next()`.
 */
export class McpTestSubscription {
  /** Notifications received after the acknowledgment, in order. */
  readonly notifications: any[] = []
  /** SSE keep-alive comments received. */
  keepAlives = 0
  /** The final response, when the server ended the stream (graceful closure). */
  result?: any
  /** Resolves when the stream ends, with the final response if there was one. */
  readonly ended: Promise<any>

  private consumed = 0
  private waiters: (() => void)[] = []
  private resolveEnded!: (result: any) => void

  constructor(
    /** The `subscriptions/listen` request id, which every message carries. */
    readonly id: string | number,
    /** What the server agreed to send. */
    readonly acknowledged: IMcpListenFilter,
    private readonly abort: AbortController,
  ) {
    this.ended = new Promise((resolve) => (this.resolveEnded = resolve))
  }

  /**
   * The next notification not returned yet (of `method`, when given),
   * waiting up to `timeoutMs` for it.
   */
  async next(method?: string, timeoutMs = 2000): Promise<any> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const index = this.notifications.findIndex(
        (n, i) => i >= this.consumed && (method === undefined || n.method === method),
      )
      if (index >= 0) {
        this.consumed = index + 1
        return this.notifications[index]
      }
      const left = deadline - Date.now()
      if (left <= 0) {
        throw new Error(`No ${method ?? 'notification'} within ${timeoutMs}ms`)
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left)
        this.waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }

  /** Close the stream from the client side (what cancels a subscription on HTTP). */
  async close(): Promise<void> {
    this.abort.abort()
    await this.ended
  }

  /** @internal */
  receive(message: any): void {
    if (message.method !== undefined && message.id === undefined) {
      this.notifications.push(message)
    } else {
      this.result = message
    }
    this.wake()
  }

  /** @internal */
  end(): void {
    this.resolveEnded(this.result)
    this.wake()
  }

  private wake(): void {
    const waiters = this.waiters
    this.waiters = []
    waiters.forEach((wake) => wake())
  }
}

/** Rounds a client answers before giving up on a request that keeps asking. */
const MAX_INPUT_ROUNDS = 10

/**
 * Speaks MCP 2026-07-28 over Streamable HTTP to a harness-mounted server:
 * every request carries the required `_meta` and the mirrored headers.
 */
export class McpTestClient {
  /** Input requests the server sent this client, in order (with `withElicitation`). */
  readonly asked: IMcpAskedInput[] = []

  private nextId = 1

  constructor(
    private readonly baseUrl: () => string,
    private readonly defaultPath: string,
    private readonly defaultHeaders: Record<string, string>,
    private readonly clientInfo: IMcpImplementation,
    private readonly clientCapabilities: Record<string, unknown> = {},
    private readonly inputHandler?: McpInputHandler,
  ) {}

  /**
   * A client that declares elicitation (`form` and `url` by default) and
   * answers each input request with `handler`, retrying the request with
   * the answers and the echoed `requestState` until it completes. What the
   * server asked is recorded in `asked`.
   */
  withElicitation(
    handler: McpInputHandler,
    modes: McpElicitationMode[] = ['form', 'url'],
  ): McpTestClient {
    return new McpTestClient(
      this.baseUrl,
      this.defaultPath,
      this.defaultHeaders,
      this.clientInfo,
      { ...this.clientCapabilities, elicitation: Object.fromEntries(modes.map((m) => [m, {}])) },
      handler,
    )
  }

  /** POST any body (or send any HTTP method) to the endpoint, with no MCP headers added. */
  async raw(body?: unknown, options: IMcpRawOptions = {}): Promise<IMcpResponse> {
    const headers: Record<string, string> = { ...this.defaultHeaders, ...options.headers }
    let payload: string | undefined
    if (body !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json'
      payload = typeof body === 'string' ? body : JSON.stringify(body)
    }
    const response = await fetch(new URL(options.path ?? this.defaultPath, this.baseUrl()), {
      method: options.method ?? 'POST',
      headers,
      body: payload,
    })
    const text = await response.text()
    if (response.headers.get('content-type')?.startsWith('text/event-stream')) {
      const messages = parseSseMessages(text)
      return {
        status: response.status,
        body: messages.find((m) => m.id !== undefined && !m.method) ?? null,
        headers: response.headers,
        notifications: messages.filter((m) => m.method !== undefined && m.id === undefined),
      }
    }
    let parsed: any = text
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      // keep raw text when the response is not JSON
    }
    return { status: response.status, body: parsed, headers: response.headers, notifications: [] }
  }

  /** Send a JSON-RPC request with the required `_meta` and headers. */
  request(
    method: string,
    params: Record<string, unknown> = {},
    options: IMcpRequestOptions = {},
  ): Promise<IMcpResponse> {
    const name =
      method === 'resources/read'
        ? params.uri
        : method === 'tools/call' || method === 'prompts/get'
          ? params.name
          : undefined
    const headers: Record<string, string> = {
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      'Mcp-Method': method,
      ...(typeof name === 'string' ? { 'Mcp-Name': encodeHeaderValue(name) } : {}),
      ...options.headers,
    }
    const body = {
      jsonrpc: '2.0',
      id: options.id ?? this.nextId++,
      method,
      params: {
        ...params,
        _meta: {
          [MCP_META.protocolVersion]: MCP_PROTOCOL_VERSION,
          [MCP_META.clientInfo]: this.clientInfo,
          [MCP_META.clientCapabilities]: options.clientCapabilities ?? this.clientCapabilities,
          ...options.meta,
        },
      },
    }
    return this.raw(body, { headers, path: options.path })
  }

  async discover(options?: IMcpRequestOptions): Promise<IMcpDiscoverResult> {
    return this.result(await this.request('server/discover', {}, options))
  }

  async listTools(options?: IMcpRequestOptions): Promise<IMcpTool[]> {
    const result: IMcpListToolsResult = this.result(await this.request('tools/list', {}, options))
    return result.tools
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    options?: IMcpRequestOptions,
  ): Promise<IMcpCallToolResult> {
    return this.fulfil('tools/call', { name, arguments: args }, options)
  }

  /** Every resource, following `nextCursor` through all the pages. */
  async listResources(options?: IMcpRequestOptions): Promise<IMcpResource[]> {
    const resources: IMcpResource[] = []
    let cursor: string | undefined
    for (let pages = 0; pages < 1000; pages++) {
      const page = await this.listResourcesPage(cursor, options)
      resources.push(...page.resources)
      if (page.nextCursor === undefined) return resources
      cursor = page.nextCursor
    }
    throw new Error('resources/list did not stop handing out cursors after 1000 pages')
  }

  /** One page of `resources/list`, with its `nextCursor` and cache hints. */
  async listResourcesPage(
    cursor?: string,
    options?: IMcpRequestOptions,
  ): Promise<IMcpListResourcesResult> {
    return this.result(
      await this.request('resources/list', cursor === undefined ? {} : { cursor }, options),
    )
  }

  async listResourceTemplates(options?: IMcpRequestOptions): Promise<IMcpResourceTemplate[]> {
    const result: IMcpListResourceTemplatesResult = this.result(
      await this.request('resources/templates/list', {}, options),
    )
    return result.resourceTemplates
  }

  async readResource(uri: string, options?: IMcpRequestOptions): Promise<IMcpReadResourceResult> {
    return this.fulfil('resources/read', { uri }, options)
  }

  async listPrompts(options?: IMcpRequestOptions): Promise<IMcpPrompt[]> {
    const result: IMcpListPromptsResult = this.result(
      await this.request('prompts/list', {}, options),
    )
    return result.prompts
  }

  async getPrompt(
    name: string,
    args: Record<string, string> = {},
    options?: IMcpRequestOptions,
  ): Promise<IMcpGetPromptResult> {
    return this.fulfil('prompts/get', { name, arguments: args }, options)
  }

  /**
   * Open a `subscriptions/listen` stream. Resolves once the server
   * acknowledged it (`subscription.acknowledged`); throws `McpHarnessError`
   * when the request is refused.
   */
  async listen(
    notifications: IMcpListenFilter,
    options: IMcpRequestOptions = {},
  ): Promise<McpTestSubscription> {
    const id = options.id ?? this.nextId++
    const abort = new AbortController()
    const response = await fetch(new URL(options.path ?? this.defaultPath, this.baseUrl()), {
      method: 'POST',
      signal: abort.signal,
      headers: {
        ...this.defaultHeaders,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
        'Mcp-Method': 'subscriptions/listen',
        ...options.headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'subscriptions/listen',
        params: {
          notifications,
          _meta: {
            [MCP_META.protocolVersion]: MCP_PROTOCOL_VERSION,
            [MCP_META.clientInfo]: this.clientInfo,
            [MCP_META.clientCapabilities]: options.clientCapabilities ?? this.clientCapabilities,
            ...options.meta,
          },
        },
      }),
    })
    if (!response.headers.get('content-type')?.startsWith('text/event-stream')) {
      const text = await response.text()
      let body: any = text
      try {
        body = JSON.parse(text)
      } catch {
        // not JSON
      }
      if (body?.error) throw new McpHarnessError(response.status, body.error)
      throw new Error(`subscriptions/listen failed with HTTP ${response.status}: ${text}`)
    }

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let subscription: McpTestSubscription | undefined
    let acknowledged!: (value: McpTestSubscription) => void
    let failed!: (err: unknown) => void
    const ready = new Promise<McpTestSubscription>((resolve, reject) => {
      acknowledged = resolve
      failed = reject
    })
    const handle = (event: string) => {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
      if (data === '') {
        if (subscription && /^:/m.test(event)) subscription.keepAlives++
        return
      }
      const message = JSON.parse(data)
      if (!subscription) {
        if (message.method !== 'notifications/subscriptions/acknowledged') {
          failed(new Error(`subscriptions/listen: expected the acknowledgment first, got ${data}`))
          return
        }
        subscription = new McpTestSubscription(id, message.params.notifications, abort)
        subscription.receive(message)
        subscription.notifications.length = 0
        acknowledged(subscription)
        return
      }
      subscription.receive(message)
    }
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const events = buffer.split(/\r?\n\r?\n/)
          buffer = events.pop() ?? ''
          events.forEach(handle)
        }
      } catch {
        // aborted by close(), or the connection dropped
      } finally {
        if (subscription) subscription.end()
        else failed(new Error('subscriptions/listen: the stream ended before the acknowledgment'))
      }
    })()
    return ready
  }

  /** Suggestions for an argument of a prompt, given what was typed and the other arguments. */
  completePrompt(
    name: string,
    argument: string,
    value: string,
    args?: Record<string, string>,
    options?: IMcpRequestOptions,
  ): Promise<IMcpCompletion> {
    return this.complete({ type: 'ref/prompt', name }, argument, value, args, options)
  }

  /** Suggestions for a variable of a resource template (its exact URI template). */
  completeResource(
    uriTemplate: string,
    argument: string,
    value: string,
    args?: Record<string, string>,
    options?: IMcpRequestOptions,
  ): Promise<IMcpCompletion> {
    return this.complete({ type: 'ref/resource', uri: uriTemplate }, argument, value, args, options)
  }

  private async complete(
    ref: IMcpCompletionRef,
    argument: string,
    value: string,
    args: Record<string, string> | undefined,
    options?: IMcpRequestOptions,
  ): Promise<IMcpCompletion> {
    const params = {
      ref,
      argument: { name: argument, value },
      ...(args ? { context: { arguments: args } } : {}),
    }
    const result: IMcpCompleteResult = this.result(
      await this.request('completion/complete', params, options),
    )
    return result.completion
  }

  /** Send a request that may ask for input, answering each round with the handler. */
  private async fulfil(
    method: string,
    params: Record<string, unknown>,
    options: IMcpRequestOptions = {},
  ): Promise<any> {
    let retry = params
    for (let round = 0; round <= MAX_INPUT_ROUNDS; round++) {
      // Every retry is a new request: never reuse a fixed JSON-RPC id.
      const result = this.result(
        await this.request(method, retry, round === 0 ? options : { ...options, id: undefined }),
      )
      if (result.resultType !== 'input_required') return result
      if (!this.inputHandler) throw new McpHarnessInputRequired(result)
      const inputResponses: Record<string, IMcpElicitResult> = {}
      for (const [key, request] of Object.entries(
        (result as IMcpInputRequiredResult).inputRequests ?? {},
      )) {
        this.asked.push({ key, request })
        inputResponses[key] = await this.inputHandler(request, key)
      }
      retry = {
        ...params,
        ...(Object.keys(inputResponses).length > 0 ? { inputResponses } : {}),
        ...(result.requestState !== undefined ? { requestState: result.requestState } : {}),
      }
    }
    throw new Error(`${method}: still asking for input after ${MAX_INPUT_ROUNDS} rounds`)
  }

  private result(response: IMcpResponse): any {
    if (response.body?.error) {
      throw new McpHarnessError(response.status, response.body.error)
    }
    if (response.status !== 200 || !response.body?.result) {
      throw new Error(
        `MCP request failed with HTTP ${response.status}: ${JSON.stringify(response.body)}`,
      )
    }
    return response.body.result
  }
}

/** JSON-RPC messages carried by an SSE body (`data:` lines, events split by blank lines). */
function parseSseMessages(text: string): any[] {
  return text
    .split(/\r?\n\r?\n/)
    .map((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n'),
    )
    .filter((data) => data !== '')
    .map((data) => JSON.parse(data))
}

/** Header-safe form of a value, using the spec's base64 sentinel when needed. */
function encodeHeaderValue(value: string): string {
  const safe = /^[\x21-\x7E]([\x20-\x7E]*[\x21-\x7E])?$/.test(value)
  if (safe && !/^=\?base64\?.*\?=$/.test(value)) return value
  return `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

/**
 * Mounts `@mcpServer` classes on a private HTTP server (ephemeral port) and
 * exercises the real pipeline: origin check, guards and other middlewares,
 * protocol validation, tool argument validation and execution.
 */
export class McpHarness extends McpTestClient {
  readonly container: DependencyContainer
  readonly jwt?: TestJwt

  private server: Server
  private baseUrlValue: string
  private readonly path: string
  private readonly info: IMcpImplementation
  private readonly capabilities: Record<string, unknown>

  private constructor(options: IMcpHarnessOptions) {
    const child = container.createChildContainer()
    child.register(Container, { useValue: child })
    registerTestDefaults(child)
    const first = options.servers[0]
    if (!first) {
      throw new Error('McpHarness: pass at least one @mcpServer class')
    }
    const path =
      child.resolve(McpServerMetadataStore).getServerMetadata(first).config.path ?? '/mcp'
    const info = options.clientInfo ?? { name: 'wabot-mcp-harness', version: '1.0.0' }
    let self: McpHarness | undefined
    const capabilities = options.clientCapabilities ?? {}
    super(() => self!.baseUrlValue, path, {}, info, capabilities)
    self = this
    this.baseUrlValue = ''
    this.path = path
    this.info = info
    this.capabilities = capabilities

    if (options.jwt) {
      this.jwt = setupTestJwt(options.jwt === true ? {} : options.jwt)
      child.registerInstance(JwtConfig, this.jwt.config)
    }
    for (const [token, instance] of options.register ?? []) {
      child.registerInstance(token, instance)
    }
    this.container = child

    const httpServerProvider = new HttpServerProvider()
    const expressProvider = new ExpressProvider(httpServerProvider)
    registerMcpServers(options.servers, { baseContainer: child, expressProvider })
    this.server = httpServerProvider.getHttpServer()
  }

  static async create(options: IMcpHarnessOptions): Promise<McpHarness> {
    if (options.widgetFiles) {
      await discoverWidgets(options.widgetFiles)
    }
    const harness = new McpHarness(options)
    await harness.startServer()
    return harness
  }

  private startServer(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        const address = this.server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('McpHarness: could not determine server port'))
          return
        }
        this.baseUrlValue = `http://127.0.0.1:${address.port}`
        resolve()
      })
    })
  }

  /** Base URL of the HTTP server (without the endpoint path). */
  get url(): string {
    return this.baseUrlValue
  }

  /**
   * Send a file to an upload link a tool handed out (`Uploads.create`), as
   * `curl -T` would: to this harness, whatever origin the link names.
   */
  async upload(
    url: string,
    file: Buffer | string,
    options: { name?: string } = {},
  ): Promise<{ status: number; body: any }> {
    const target = new URL(url)
    const response = await fetch(new URL(target.pathname + target.search, this.baseUrlValue), {
      method: 'PUT',
      body: new Uint8Array(typeof file === 'string' ? Buffer.from(file) : file),
      headers: options.name ? { 'X-File-Name': encodeURIComponent(options.name) } : {},
    })
    return { status: response.status, body: await response.json().catch(() => undefined) }
  }

  /** Full URL of the (first) MCP endpoint, for real MCP clients. */
  get endpoint(): string {
    return new URL(this.path, this.baseUrlValue).toString()
  }

  /** A client that sends these headers on every request (e.g. an API key). */
  withHeaders(headers: Record<string, string>): McpTestClient {
    return new McpTestClient(
      () => this.baseUrlValue,
      this.path,
      headers,
      this.info,
      this.capabilities,
    )
  }

  /**
   * A client that declares it renders MCP App widgets: it sees tools'
   * `_meta.ui`, app-only tools and the `ui://` resources.
   */
  withAppsSupport(headers: Record<string, string> = {}): McpTestClient {
    return new McpTestClient(() => this.baseUrlValue, this.path, headers, this.info, {
      ...this.capabilities,
      extensions: { [MCP_UI_EXTENSION]: { mimeTypes: [MCP_APP_MIME_TYPE] } },
    })
  }

  /**
   * A client that sends every request with a freshly signed JWT for
   * `authInfo` (requires the jwt option), for servers behind `@jwtGuard`.
   */
  as(authInfo: object, options: { audience?: string } = {}): McpTestClient {
    const jwt = this.jwt
    if (!jwt) {
      throw new Error('McpHarness: enable the jwt option to use as(authInfo)')
    }
    return this.withHeaders({
      Authorization: `Bearer ${jwt.sign(authInfo, { audience: options.audience })}`,
    })
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()))
      // Open subscriptions/listen streams would keep it waiting forever.
      this.server.closeAllConnections()
    })
  }
}

export function createMcpHarness(options: IMcpHarnessOptions): Promise<McpHarness> {
  return McpHarness.create(options)
}
