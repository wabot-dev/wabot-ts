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
    await harness.listen()
    return harness
  }

  private listen(): Promise<void> {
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
    })
  }
}

export function createMcpHarness(options: IMcpHarnessOptions): Promise<McpHarness> {
  return McpHarness.create(options)
}
