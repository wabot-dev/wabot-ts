import { Auth } from '@/core/auth'
import { DescriptionMetadataStore } from '@/core/description'
import { Env } from '@/core/env'
import { type IConstructor } from '@/core/generics'
import { type DependencyContainer } from '@/core/injection'
import { Logger } from '@/core/logger'
import { type IMiddleware, RestControllerMetadataStore } from '@/feature/rest-controller'
import { type IToolSchema, resultTextOf, ToolInvoker, ToolMetadataStore } from '@/feature/tool'
import { McpContent } from './McpContent'
import { McpError } from './McpError'
import { McpCapabilityRequired, McpInputRequired } from './McpInput'
import { McpRequestContext } from './McpRequestContext'
import { digest, McpRequestStateSigner } from './McpRequestState'
import { McpServerMembers } from './McpServerMembers'
import { McpWidgets } from './McpWidgets'
import { McpChangeBus, type IMcpChange } from './subscriptions/McpChangeBus'
import { McpSubscriptions } from './subscriptions/McpSubscriptions'
import { McpAccessToken } from './auth/McpAccessToken'
import { type IMcpAuthorization } from './auth/IMcpAuthorization'
import { McpAuthorizationStore } from './auth/McpAuthorizationStore'
import { McpOAuth } from './auth/McpOAuth'
import { clientSupportsMcpApps, type IMcpUiToolMeta, MCP_LIVE_META_KEY } from './app/appProtocol'
import { type IMcpServerConfig, McpServerMetadataStore } from './metadata'
import {
  type IMcpCallToolResult,
  type IMcpClientCapabilities,
  type IMcpCompleteResult,
  type IMcpCompletionRef,
  type IMcpDiscoverResult,
  type IMcpGetPromptResult,
  type IMcpImplementation,
  type IMcpInputRequiredResult,
  type IMcpJsonRpcResponse,
  type IMcpListenFilter,
  type IMcpListPromptsResult,
  type IMcpListResourcesResult,
  type IMcpListResourceTemplatesResult,
  type IMcpListToolsResult,
  type IMcpReadResourceResult,
  type IMcpResult,
  type IMcpContentBlock,
  type IMcpServerCapabilities,
  type IMcpTool,
  type IMcpToolAnnotations,
  MCP_META,
  MCP_SUPPORTED_VERSIONS,
  type McpRequestId,
} from './protocol'

const DEFAULT_PATH = '/mcp'
const DEFAULT_TTL_MS = 5 * 60 * 1000
/** Tool names SHOULD be 1-128 characters from this set (spec, `tools.md`). */
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/

/** URIs one `subscriptions/listen` stream may watch. */
const MAX_RESOURCE_SUBSCRIPTIONS = 100
const LISTEN_FLAGS = ['toolsListChanged', 'promptsListChanged', 'resourcesListChanged'] as const

/** The open response a `subscriptions/listen` stream writes to (SSE on HTTP). */
export interface IMcpListenStream {
  /** Aborts when the client closes the stream. */
  readonly signal: AbortSignal
  notify(method: string, params: Record<string, unknown>): void
  /** A line clients ignore, sent to keep idle connections open through proxies. */
  keepAlive(): void
  /** The final response: ends the stream. */
  send(status: number, body: IMcpJsonRpcResponse): void
}

/** A JSON-RPC message that passed the envelope checks. */
export type IMcpMessage =
  | { kind: 'request'; id: McpRequestId; method: string; params: Record<string, unknown> }
  | { kind: 'notification'; method: string; params: Record<string, unknown> }

export interface IMcpServerRuntimeOptions {
  /** esbuild aliases for bundling widgets on demand (in-repo development). */
  widgetAlias?: Record<string, string>
}

/** The required per-request `_meta` fields, read and checked. */
export interface IMcpRequestMeta {
  protocolVersion: string
  clientCapabilities: IMcpClientCapabilities
  clientInfo?: IMcpImplementation
  /** `_meta.progressToken`, when the client asked for progress notifications. */
  progressToken?: string | number
  /** The raw `_meta`, for trace-context propagation. */
  raw: Record<string, unknown>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** JWT claims that change from one token to the next for the same caller. */
const VOLATILE_CLAIMS = ['iat', 'exp', 'nbf', 'jti']

/**
 * Who is calling, as a digest: the OAuth subject (and client), else what a
 * guard assigned to `Auth`, else anonymous. A request state is only accepted
 * from the caller it was issued to.
 */
function requestPrincipal(container: DependencyContainer): string {
  if (container.isRegistered(McpAccessToken)) {
    const token = container.resolve(McpAccessToken)
    return digest({ iss: token.issuer, sub: token.subject, client: token.clientId })
  }
  const auth = container.resolve<Auth<any>>(Auth)
  if (!auth.isAssigned()) return 'anonymous'
  const info = auth.require() as Record<string, unknown>
  if (!isObject(info)) return digest(info)
  return digest(
    Object.fromEntries(Object.entries(info).filter(([k]) => !VOLATILE_CLAIMS.includes(k))),
  )
}

/** Converts the provider-neutral tool schema into an MCP tool definition. */
export function toMcpTool(schema: IToolSchema): IMcpTool {
  const properties = Object.fromEntries(schema.parameters.map((p) => [p.name, p.schema]))
  const required = schema.parameters.filter((p) => p.required).map((p) => p.name)
  const hints = schema.hints
  const annotations: IMcpToolAnnotations = {
    ...(hints?.readOnly !== undefined ? { readOnlyHint: hints.readOnly } : {}),
    ...(hints?.destructive !== undefined ? { destructiveHint: hints.destructive } : {}),
    ...(hints?.idempotent !== undefined ? { idempotentHint: hints.idempotent } : {}),
    ...(hints?.openWorld !== undefined ? { openWorldHint: hints.openWorld } : {}),
  }
  return {
    name: schema.name,
    ...(schema.title ? { title: schema.title } : {}),
    ...(schema.icons ? { icons: schema.icons } : {}),
    description: schema.description,
    ...(schema.outputSchema
      ? { outputSchema: schema.outputSchema as unknown as Record<string, unknown> }
      : {}),
    ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
    inputSchema: {
      type: 'object',
      ...(schema.parameters.length > 0 ? { properties } : {}),
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    },
  }
}

/**
 * Transport-agnostic core of one `@mcpServer`: checks the JSON-RPC envelope
 * and the per-request `_meta`, and answers discovery, tools, resources and
 * prompts. Every list is built once, when the runtime is created, so a
 * misconfigured server fails at startup.
 */
export class McpServerRuntime {
  readonly path: string
  readonly serverInfo: IMcpImplementation
  readonly middlewares: IConstructor<IMiddleware>[]
  readonly config: IMcpServerConfig
  /**
   * How callers are authorized: the OAuth resource server of `oauth`, or the
   * provider an addon registered for this class (MCP Teams).
   */
  readonly authorization?: IMcpAuthorization

  /** `tools/list` for clients that render MCP App widgets (with `_meta.ui`). */
  private readonly tools: IMcpTool[]
  /** `tools/list` for other clients: no `_meta.ui`, no app-only tools. */
  private readonly plainTools: IMcpTool[]
  private readonly toolClasses: IConstructor<any>[]
  private readonly members: McpServerMembers
  private readonly widgets: McpWidgets
  /** `@mcpScopes` per tool name. */
  private readonly toolScopes = new Map<string, string[]>()
  private readonly ttlMs: number
  private readonly cacheScope: 'public' | 'private'
  private readonly toolMetadataStore: ToolMetadataStore
  private readonly descriptionStore: DescriptionMetadataStore
  private readonly logger = new Logger('wabot:mcp')

  constructor(
    readonly serverConstructor: IConstructor<any>,
    baseContainer: DependencyContainer,
    options: IMcpServerRuntimeOptions = {},
  ) {
    const { config } = baseContainer
      .resolve(McpServerMetadataStore)
      .getServerMetadata(serverConstructor)
    this.config = config
    this.path = config.path ?? DEFAULT_PATH
    this.serverInfo = {
      name: config.name ?? serverConstructor.name,
      version: config.version ?? '1.0.0',
      ...(config.title ? { title: config.title } : {}),
      ...(config.description ? { description: config.description } : {}),
      ...(config.websiteUrl ? { websiteUrl: config.websiteUrl } : {}),
    }
    this.middlewares = baseContainer
      .resolve(RestControllerMetadataStore)
      .getClassMiddlewares(serverConstructor)
      .map((x) => x.middlewareConstructor)

    this.toolMetadataStore = baseContainer.resolve(ToolMetadataStore)
    this.descriptionStore = baseContainer.resolve(DescriptionMetadataStore)
    const provider = baseContainer.resolve(McpAuthorizationStore).get(serverConstructor)
    if (provider && config.oauth) {
      throw new Error(
        `@mcpServer ${serverConstructor.name}: use either the oauth option or a team, not both`,
      )
    }
    this.toolClasses = [...(config.tools ?? []), ...(provider?.tools ?? [])]
    this.widgets = new McpWidgets(
      this.serverInfo.name,
      this.toolClasses,
      baseContainer,
      options.widgetAlias,
    )
    const plainTools = this.createInvoker(baseContainer).schema().map(toMcpTool)
    for (const tool of plainTools) {
      if (!TOOL_NAME_PATTERN.test(tool.name)) {
        this.logger.warn(
          `MCP tool name '${tool.name}' should be 1-128 characters of A-Z a-z 0-9 _ - .`,
        )
      }
    }
    for (const tip of this.widgets.tips) this.logger.warn(tip)
    this.tools = plainTools.map((tool) => {
      const ui = this.widgets.toolMeta.get(tool.name)
      if (!ui) return tool
      const live = this.widgets.live.get(tool.name)
      return {
        ...tool,
        _meta: { ...tool._meta, ui, ...(live ? { [MCP_LIVE_META_KEY]: live } : {}) },
      }
    })
    this.plainTools = plainTools.filter((tool) => {
      const visibility = this.widgets.toolMeta.get(tool.name)?.visibility
      return !visibility || visibility.includes('model')
    })

    this.members = new McpServerMembers(serverConstructor, baseContainer)

    const store = baseContainer.resolve(McpServerMetadataStore)
    for (const toolClass of this.toolClasses) {
      for (const [name, scopes] of store.getToolScopes(toolClass)) {
        if (plainTools.some((tool) => tool.name === name)) this.toolScopes.set(name, scopes)
      }
    }
    const scopes = [...new Set([...this.toolScopes.values()].flat())]
    if (config.oauth) {
      this.authorization = new McpOAuth(config.oauth, baseContainer, {
        resourceName: this.serverInfo.title ?? this.serverInfo.name,
        scopesSupported: scopes,
        mountPath: this.path,
      })
    } else if (provider) {
      this.authorization = provider.create({
        serverConstructor,
        config,
        name: this.serverInfo.name,
        title: this.serverInfo.title,
        path: this.path,
        scopes,
        baseContainer,
      })
    }

    this.ttlMs = config.cache?.ttlMs ?? DEFAULT_TTL_MS
    // Guarded answers depend on who asks: never let a shared cache reuse them.
    this.cacheScope =
      config.cache?.scope ??
      (this.middlewares.length > 0 || this.authorization ? 'private' : 'public')
  }

  /** Tools are advertised when configured, or when the server has nothing else to offer. */
  private get servesTools(): boolean {
    return (
      this.toolClasses.length > 0 || (!this.servesResources && this.members.prompts.length === 0)
    )
  }

  private get servesResources(): boolean {
    return this.members.hasResources || this.widgets.size > 0
  }

  /** Tool lists that depend on the caller, with a way to tell each caller theirs changed. */
  private get toolsChangePerCaller(): boolean {
    return !!this.authorization?.canSee && !!this.authorization.subject
  }

  get capabilities(): IMcpServerCapabilities {
    return {
      ...(this.servesTools ? { tools: { listChanged: this.toolsChangePerCaller } } : {}),
      ...(this.servesResources
        ? {
            resources: {
              ...(this.members.hasResources ? { subscribe: true } : {}),
              ...(this.members.hasLists ? { listChanged: true } : {}),
            },
          }
        : {}),
      ...(this.members.prompts.length > 0 ? { prompts: { listChanged: false } } : {}),
      ...(this.members.hasCompletions ? { completions: {} } : {}),
    }
  }

  /** Tool invoker bound to `container` (the per-request container at call time). */
  createInvoker(container: DependencyContainer): ToolInvoker {
    return new ToolInvoker(
      this.toolClasses,
      container,
      this.toolMetadataStore,
      this.descriptionStore,
      { allow: this.config.allow, deny: this.config.deny },
    )
  }

  /**
   * Check the JSON-RPC 2.0 envelope. The body must be one request or one
   * notification: batches and client-sent responses are refused.
   */
  parseMessage(body: unknown): IMcpMessage {
    if (Array.isArray(body)) {
      throw McpError.invalidRequest('Invalid Request: batches are not supported')
    }
    if (!isObject(body) || body.jsonrpc !== '2.0') {
      throw McpError.invalidRequest('Invalid Request: expected a JSON-RPC 2.0 message')
    }
    if (typeof body.method !== 'string') {
      throw McpError.invalidRequest('Invalid Request: missing method')
    }
    if (body.params !== undefined && !isObject(body.params)) {
      throw McpError.invalidRequest('Invalid Request: params must be an object')
    }
    const params = (body.params ?? {}) as Record<string, unknown>
    if (!('id' in body)) {
      return { kind: 'notification', method: body.method, params }
    }
    const id = body.id
    if (typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id))) {
      throw McpError.invalidRequest('Invalid Request: id must be a string or a number')
    }
    return { kind: 'request', id, method: body.method, params }
  }

  /** The id of `body` when it carries a usable one, for error responses. */
  static readId(body: unknown): McpRequestId | undefined {
    if (!isObject(body)) return undefined
    const id = body.id
    return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id))
      ? id
      : undefined
  }

  /**
   * Read the required per-request `_meta`. A legacy `initialize` handshake
   * gets `-32022` listing the supported versions, which is how a client
   * learns this server speaks the stateless revision only.
   */
  readMeta(message: Extract<IMcpMessage, { kind: 'request' }>): IMcpRequestMeta {
    if (message.method === 'initialize') {
      const requested = message.params.protocolVersion
      throw McpError.unsupportedProtocolVersion(typeof requested === 'string' ? requested : '')
    }
    const meta = message.params._meta
    if (!isObject(meta)) {
      throw McpError.invalidParams('Invalid params: missing _meta', 400)
    }
    const protocolVersion = meta[MCP_META.protocolVersion]
    if (typeof protocolVersion !== 'string' || protocolVersion === '') {
      throw McpError.invalidParams(
        `Invalid params: missing _meta["${MCP_META.protocolVersion}"]`,
        400,
      )
    }
    const clientCapabilities = meta[MCP_META.clientCapabilities]
    if (!isObject(clientCapabilities)) {
      throw McpError.invalidParams(
        `Invalid params: missing _meta["${MCP_META.clientCapabilities}"]`,
        400,
      )
    }
    const clientInfo = meta[MCP_META.clientInfo]
    const progressToken = meta.progressToken
    return {
      protocolVersion,
      progressToken:
        typeof progressToken === 'string' || typeof progressToken === 'number'
          ? progressToken
          : undefined,
      clientCapabilities: clientCapabilities as IMcpClientCapabilities,
      clientInfo: isObject(clientInfo) ? (clientInfo as unknown as IMcpImplementation) : undefined,
      raw: meta,
    }
  }

  assertSupportedVersion(protocolVersion: string): void {
    if (!MCP_SUPPORTED_VERSIONS.includes(protocolVersion)) {
      throw McpError.unsupportedProtocolVersion(protocolVersion)
    }
  }

  /** Answer a checked request. `container` is the per-request container. */
  async dispatch(
    message: Extract<IMcpMessage, { kind: 'request' }>,
    container: DependencyContainer,
    meta?: Pick<IMcpRequestMeta, 'clientCapabilities'>,
  ): Promise<IMcpResult | IMcpInputRequiredResult> {
    const { method, params } = message
    const rendersApps = clientSupportsMcpApps(meta?.clientCapabilities)
    if (method === 'server/discover') {
      return this.discover()
    }
    if (this.servesTools) {
      if (method === 'tools/list') return this.listTools(params, rendersApps, container)
      if (method === 'tools/call') {
        return this.withInput(message, container, () => this.callTool(params, container))
      }
    }
    if (this.servesResources) {
      if (method === 'resources/list') return this.listResources(params, rendersApps, container)
      if (method === 'resources/templates/list') return this.listResourceTemplates(params)
      if (method === 'resources/read') {
        return this.withInput(message, container, () => this.readResource(params, container))
      }
    }
    if (this.members.prompts.length > 0) {
      if (method === 'prompts/list') return this.listPrompts(params)
      if (method === 'prompts/get') {
        return this.withInput(message, container, () => this.getPrompt(params, container))
      }
    }
    if (this.members.hasCompletions && method === 'completion/complete') {
      return this.complete(params, container)
    }
    throw McpError.methodNotFound(method)
  }

  /**
   * Serve a `subscriptions/listen` request: acknowledge the part of the
   * filter this server honors, then stream the matching notifications until
   * the client closes the stream or the process shuts down (which answers
   * the request, the spec's graceful closure).
   *
   * Prompts never change at runtime, and tools only change per caller when
   * the authorization hides tools and names callers (`subject`): only then
   * is `toolsListChanged` acknowledged, for the caller's own changes. A
   * resource URI is watched only if the caller can read it: each one is read
   * once, as the caller, before acknowledging.
   */
  async listen(
    message: Extract<IMcpMessage, { kind: 'request' }>,
    container: DependencyContainer,
    stream: IMcpListenStream,
  ): Promise<void> {
    const requested = this.readListenFilter(message.params.notifications)
    const watched = new Set<string>()
    if (this.members.hasResources) {
      for (const uri of new Set(requested.resourceSubscriptions ?? [])) {
        if (await this.canRead(uri, container)) watched.add(uri)
      }
    }
    const listChanged = requested.resourcesListChanged === true && this.members.hasLists
    const toolsChanged =
      requested.toolsListChanged === true && this.servesTools && this.toolsChangePerCaller
    const subject = toolsChanged ? this.authorization?.subject?.(container) : undefined
    const acknowledged: IMcpListenFilter = {
      ...(toolsChanged ? { toolsListChanged: true } : {}),
      ...(listChanged ? { resourcesListChanged: true } : {}),
      ...(requested.resourceSubscriptions !== undefined && this.members.hasResources
        ? { resourceSubscriptions: [...watched] }
        : {}),
    }
    if (stream.signal.aborted) return

    const meta = { [MCP_META.subscriptionId]: message.id }
    // Nothing may go out before the acknowledgment: hold changes until it is sent.
    let held: IMcpChange[] | undefined = []
    const forward = (change: IMcpChange) => {
      if (change.type === 'resource-updated' && watched.has(change.uri)) {
        stream.notify('notifications/resources/updated', { _meta: meta, uri: change.uri })
      } else if (
        change.type === 'resources-list-changed' &&
        listChanged &&
        (change.server === undefined || change.server === this.path)
      ) {
        stream.notify('notifications/resources/list_changed', { _meta: meta })
      } else if (
        change.type === 'tools-list-changed' &&
        toolsChanged &&
        (change.server === undefined || change.server === this.path) &&
        (change.subject === undefined || change.subject === subject)
      ) {
        stream.notify('notifications/tools/list_changed', { _meta: meta })
      }
    }
    const unsubscribe = await container
      .resolve(McpChangeBus)
      .subscribe((change) => (held ? held.push(change) : forward(change)))
    const keepAliveMs =
      container.resolve(Env).requireNumber('MCP_KEEPALIVE_SECONDS', { default: 25 }) * 1000
    const keepAlive = setInterval(() => stream.keepAlive(), keepAliveMs)
    let untrack = () => {}
    try {
      stream.notify('notifications/subscriptions/acknowledged', {
        _meta: meta,
        notifications: acknowledged,
      })
      const pending = held
      held = undefined
      pending.forEach(forward)

      await new Promise<void>((resolve) => {
        if (stream.signal.aborted) return resolve()
        stream.signal.addEventListener('abort', () => resolve(), { once: true })
        untrack = container.resolve(McpSubscriptions).track(() => {
          stream.send(200, {
            jsonrpc: '2.0',
            id: message.id,
            result: { resultType: 'complete', _meta: { ...this.resultMeta(), ...meta } },
          })
          resolve()
        })
      })
    } finally {
      clearInterval(keepAlive)
      unsubscribe()
      untrack()
    }
  }

  private readListenFilter(value: unknown): IMcpListenFilter {
    if (!isObject(value)) {
      throw McpError.invalidParams(
        'Invalid params: subscriptions/listen requires a notifications object',
      )
    }
    for (const flag of LISTEN_FLAGS) {
      if (value[flag] !== undefined && typeof value[flag] !== 'boolean') {
        throw McpError.invalidParams(`Invalid params: notifications.${flag} must be a boolean`)
      }
    }
    const uris = value.resourceSubscriptions
    if (uris !== undefined) {
      if (!Array.isArray(uris) || !uris.every((uri) => typeof uri === 'string')) {
        throw McpError.invalidParams(
          'Invalid params: notifications.resourceSubscriptions must be an array of URIs',
        )
      }
      if (uris.length > MAX_RESOURCE_SUBSCRIPTIONS) {
        throw McpError.invalidParams(
          `Invalid params: at most ${MAX_RESOURCE_SUBSCRIPTIONS} resourceSubscriptions per stream`,
        )
      }
    }
    return value as IMcpListenFilter
  }

  /** Whether the caller can read `uri` (widgets never change at runtime: not watchable). */
  private async canRead(uri: string, container: DependencyContainer): Promise<boolean> {
    if (this.widgets.has(uri)) return false
    try {
      await this.members.read(uri, container)
      return true
    } catch (err) {
      const expected =
        err instanceof McpError ||
        err instanceof McpInputRequired ||
        err instanceof McpCapabilityRequired
      if (!expected) this.logger.warn(`Reading ${uri} to subscribe to it failed`, err)
      return false
    }
  }

  /**
   * Run a request that may stop to ask the client for input (`tools/call`,
   * `prompts/get`, `resources/read`, the only ones the spec allows): restore
   * the answers a retry carries in its signed `requestState`, and answer
   * `input_required` when the method asked something new.
   */
  private async withInput<R extends IMcpResult>(
    message: Extract<IMcpMessage, { kind: 'request' }>,
    container: DependencyContainer,
    run: () => Promise<R>,
  ): Promise<R | IMcpInputRequiredResult> {
    if (!container.isRegistered(McpRequestContext)) return run()
    const input = container.resolve(McpRequestContext).input
    const { method, params } = message
    const signer = container.resolve(McpRequestStateSigner)
    const binding = {
      principal: requestPrincipal(container),
      request: digest({ method, name: params.name, arguments: params.arguments, uri: params.uri }),
    }
    const retry = params.requestState !== undefined || params.inputResponses !== undefined
    // Responses without a state of ours answer nothing we can trust: ignored.
    if (params.requestState !== undefined) {
      const state = signer.verify(params.requestState, binding)
      if (!input.resume(state.answers, state.asked, params.inputResponses)) {
        throw McpError.invalidParams(
          'Invalid params: inputResponses must map each key to an elicitation result',
        )
      }
    }

    let result: R | undefined
    try {
      result = await run()
    } catch (err) {
      if (err instanceof McpCapabilityRequired) throw err.toMcpError()
      if (!(err instanceof McpInputRequired)) throw err
    }
    if (input.hasPending) {
      // Interim: no cache hints.
      return {
        resultType: 'input_required',
        inputRequests: input.pending,
        requestState: signer.sign({ ...binding, answers: input.answers, asked: input.asked }),
        _meta: this.resultMeta(),
      }
    }
    if (result === undefined) {
      throw new Error(`${method}: McpInputRequired was thrown without asking anything`)
    }
    // A result built from inputs outside the cache key must not be cached.
    return retry && typeof result.ttlMs === 'number' ? { ...result, ttlMs: 0 } : result
  }

  /**
   * Lists other than a paginated `resources/list` fit in one page, so they
   * never hand out a cursor: any cursor a client sends is not ours.
   */
  private assertNoCursor(params: Record<string, unknown>): void {
    if (params.cursor !== undefined) {
      throw McpError.invalidParams('Invalid params: unknown cursor')
    }
  }

  private cacheable() {
    return { ttlMs: this.ttlMs, cacheScope: this.cacheScope, _meta: this.resultMeta() }
  }

  private resultMeta(): Record<string, unknown> {
    return { [MCP_META.serverInfo]: this.serverInfo }
  }

  private discover(): IMcpDiscoverResult {
    return {
      resultType: 'complete',
      supportedVersions: [...MCP_SUPPORTED_VERSIONS],
      capabilities: this.capabilities,
      ...(this.config.instructions ? { instructions: this.config.instructions } : {}),
      ttlMs: this.ttlMs,
      cacheScope: this.cacheScope,
      _meta: this.resultMeta(),
    }
  }

  private async listTools(
    params: Record<string, unknown>,
    rendersApps: boolean,
    container: DependencyContainer,
  ): Promise<IMcpListToolsResult> {
    this.assertNoCursor(params)
    const all = rendersApps ? await this.toolsWithVersionedViews() : this.plainTools
    const canSee = this.authorization?.canSee?.bind(this.authorization)
    // Per caller when the authorization hides tools; the cache scope is then private.
    const tools = canSee
      ? all.filter((tool) => canSee(container, this.toolScopes.get(tool.name) ?? []))
      : all
    return { resultType: 'complete', tools, ...this.cacheable() }
  }

  /** The tools with each view's URI carrying the hash of its HTML (see `McpWidgets.versionedUris`). */
  private async toolsWithVersionedViews(): Promise<IMcpTool[]> {
    if (this.widgets.size === 0) return this.tools
    const uris = await this.widgets.versionedUris()
    return this.tools.map((tool) => {
      const ui = tool._meta?.ui as IMcpUiToolMeta | undefined
      const uri = ui && uris.get(ui.resourceUri)
      return uri ? { ...tool, _meta: { ...tool._meta, ui: { ...ui, resourceUri: uri } } } : tool
    })
  }

  private async listResources(
    params: Record<string, unknown>,
    rendersApps: boolean,
    container: DependencyContainer,
  ): Promise<IMcpListResourcesResult> {
    const fixed = rendersApps
      ? [...this.members.resources, ...(await this.widgets.versionedResources())]
      : this.members.resources
    if (!this.members.hasLists) {
      this.assertNoCursor(params)
      return { resultType: 'complete', resources: fixed, ...this.cacheable() }
    }
    const page = await this.members.listResources(
      params.cursor,
      { resources: fixed, ttlMs: this.ttlMs },
      container,
    )
    return {
      resultType: 'complete',
      resources: page.resources,
      ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
      ttlMs: page.ttlMs,
      cacheScope: this.cacheScope,
      _meta: this.resultMeta(),
    }
  }

  private listResourceTemplates(params: Record<string, unknown>): IMcpListResourceTemplatesResult {
    this.assertNoCursor(params)
    return {
      resultType: 'complete',
      resourceTemplates: this.members.resourceTemplates,
      ...this.cacheable(),
    }
  }

  private async readResource(
    params: Record<string, unknown>,
    container: DependencyContainer,
  ): Promise<IMcpReadResourceResult> {
    const uri = params.uri
    if (typeof uri !== 'string' || uri === '') {
      throw McpError.invalidParams('Invalid params: resources/read requires a string uri')
    }
    if (this.widgets.has(uri)) {
      const { contents, builtOnDemand } = await this.widgets.read(uri)
      return {
        resultType: 'complete',
        contents,
        // Bundled from source on each read in dev: never let the host keep a stale copy.
        ttlMs: builtOnDemand ? 0 : this.ttlMs,
        cacheScope: this.cacheScope,
        _meta: this.resultMeta(),
      }
    }
    const { contents, ttlMs } = await this.members.read(uri, container)
    return {
      resultType: 'complete',
      contents,
      ttlMs,
      cacheScope: this.cacheScope,
      _meta: this.resultMeta(),
    }
  }

  private listPrompts(params: Record<string, unknown>): IMcpListPromptsResult {
    this.assertNoCursor(params)
    return { resultType: 'complete', prompts: this.members.prompts, ...this.cacheable() }
  }

  private async getPrompt(
    params: Record<string, unknown>,
    container: DependencyContainer,
  ): Promise<IMcpGetPromptResult> {
    const name = params.name
    if (typeof name !== 'string') {
      throw McpError.invalidParams('Invalid params: prompts/get requires a string name')
    }
    const args = params.arguments
    if (args !== undefined && !isObject(args)) {
      throw McpError.invalidParams('Invalid params: prompts/get arguments must be an object')
    }
    const prompt = await this.members.getPrompt(name, args ?? {}, container)
    return { resultType: 'complete', ...prompt, _meta: this.resultMeta() }
  }

  private async complete(
    params: Record<string, unknown>,
    container: DependencyContainer,
  ): Promise<IMcpCompleteResult> {
    const { ref, argument, context } = params
    const validRef =
      isObject(ref) &&
      ((ref.type === 'ref/prompt' && typeof ref.name === 'string') ||
        (ref.type === 'ref/resource' && typeof ref.uri === 'string'))
    if (!validRef) {
      throw McpError.invalidParams(
        'Invalid params: ref must be { type: "ref/prompt", name } or { type: "ref/resource", uri }',
      )
    }
    if (!isObject(argument) || typeof argument.name !== 'string') {
      throw McpError.invalidParams('Invalid params: argument must be { name, value }')
    }
    if (typeof argument.value !== 'string') {
      throw McpError.invalidParams('Invalid params: argument.value must be a string')
    }
    const args = isObject(context) ? context.arguments : undefined
    const validContext =
      context === undefined ||
      (isObject(context) &&
        (args === undefined ||
          (isObject(args) && Object.values(args).every((v) => typeof v === 'string'))))
    if (!validContext) {
      throw McpError.invalidParams('Invalid params: context.arguments must map names to strings')
    }
    const completion = await this.members.complete(
      ref as IMcpCompletionRef,
      argument.name,
      argument.value,
      (args ?? {}) as Record<string, string>,
      container,
    )
    return { resultType: 'complete', completion, _meta: this.resultMeta() }
  }

  private async callTool(
    params: Record<string, unknown>,
    container: DependencyContainer,
  ): Promise<IMcpCallToolResult> {
    const name = params.name
    if (typeof name !== 'string') {
      throw McpError.invalidParams('Invalid params: tools/call requires a string name')
    }
    const args = params.arguments
    if (args !== undefined && !isObject(args)) {
      throw McpError.invalidParams('Invalid params: tools/call arguments must be an object')
    }
    const invoker = this.createInvoker(container)
    if (!invoker.has(name)) {
      throw McpError.invalidParams(`Unknown tool: ${name}`)
    }
    if (this.authorization) {
      this.authorization.assertAllowed(container, this.toolScopes.get(name) ?? [])
    }
    const invocation = await invoker.invoke(name, args ?? {})
    // A live view calls the same tool again with the same arguments.
    const live = invocation.isError ? undefined : this.widgets.live.get(name)
    // A note (withNote) is its own block, after the result: the result's text
    // stays the JSON of structuredContent.
    const result: IMcpContentBlock[] =
      !invocation.isError && invocation.value instanceof McpContent
        ? invocation.value.blocks
        : [{ type: 'text', text: resultTextOf(invocation) }]
    const content: IMcpContentBlock[] =
      invocation.note === undefined ? result : [...result, { type: 'text', text: invocation.note }]
    return {
      resultType: 'complete',
      content,
      ...(invocation.structured !== undefined ? { structuredContent: invocation.structured } : {}),
      ...(invocation.isError ? { isError: true } : {}),
      _meta: live
        ? {
            ...this.resultMeta(),
            [MCP_LIVE_META_KEY]: { ...live, tool: name, arguments: args ?? {} },
          }
        : this.resultMeta(),
    }
  }
}
