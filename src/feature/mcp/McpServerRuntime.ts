import { DescriptionMetadataStore } from '@/core/description'
import { type IConstructor } from '@/core/generics'
import { type DependencyContainer } from '@/core/injection'
import { Logger } from '@/core/logger'
import { type IMiddleware, RestControllerMetadataStore } from '@/feature/rest-controller'
import { type IToolSchema, ToolInvoker, ToolMetadataStore } from '@/feature/tool'
import { McpError } from './McpError'
import { type IMcpServerConfig, McpServerMetadataStore } from './metadata'
import {
  type IMcpCallToolResult,
  type IMcpClientCapabilities,
  type IMcpDiscoverResult,
  type IMcpImplementation,
  type IMcpListToolsResult,
  type IMcpResult,
  type IMcpServerCapabilities,
  type IMcpTool,
  MCP_META,
  MCP_SUPPORTED_VERSIONS,
  type McpRequestId,
} from './protocol'

const DEFAULT_PATH = '/mcp'
const DEFAULT_TTL_MS = 5 * 60 * 1000
/** Tool names SHOULD be 1-128 characters from this set (spec, `tools.md`). */
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/

/** A JSON-RPC message that passed the envelope checks. */
export type IMcpMessage =
  | { kind: 'request'; id: McpRequestId; method: string; params: Record<string, unknown> }
  | { kind: 'notification'; method: string; params: Record<string, unknown> }

/** The required per-request `_meta` fields, read and checked. */
export interface IMcpRequestMeta {
  protocolVersion: string
  clientCapabilities: IMcpClientCapabilities
  clientInfo?: IMcpImplementation
  /** The raw `_meta`, for trace-context propagation. */
  raw: Record<string, unknown>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Converts the provider-neutral tool schema into an MCP tool definition. */
export function toMcpTool(schema: IToolSchema): IMcpTool {
  const properties = Object.fromEntries(schema.parameters.map((p) => [p.name, p.schema]))
  const required = schema.parameters.filter((p) => p.required).map((p) => p.name)
  return {
    name: schema.name,
    description: schema.description,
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
 * and the per-request `_meta`, and answers `server/discover`, `tools/list`
 * and `tools/call`. The tool list is built once, when the runtime is
 * created, so a misconfigured server fails at startup.
 */
export class McpServerRuntime {
  readonly path: string
  readonly serverInfo: IMcpImplementation
  readonly middlewares: IConstructor<IMiddleware>[]
  readonly config: IMcpServerConfig

  private readonly tools: IMcpTool[]
  private readonly toolClasses: IConstructor<any>[]
  private readonly ttlMs: number
  private readonly cacheScope: 'public' | 'private'
  private readonly toolMetadataStore: ToolMetadataStore
  private readonly descriptionStore: DescriptionMetadataStore
  private readonly logger = new Logger('wabot:mcp')

  constructor(
    readonly serverConstructor: IConstructor<any>,
    baseContainer: DependencyContainer,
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
    this.toolClasses = config.tools ?? []
    this.tools = this.createInvoker(baseContainer).schema().map(toMcpTool)
    for (const tool of this.tools) {
      if (!TOOL_NAME_PATTERN.test(tool.name)) {
        this.logger.warn(
          `MCP tool name '${tool.name}' should be 1-128 characters of A-Z a-z 0-9 _ - .`,
        )
      }
    }

    this.ttlMs = config.cache?.ttlMs ?? DEFAULT_TTL_MS
    this.cacheScope = config.cache?.scope ?? (this.middlewares.length > 0 ? 'private' : 'public')
  }

  get capabilities(): IMcpServerCapabilities {
    return { tools: { listChanged: false } }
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
    return {
      protocolVersion,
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
  ): Promise<IMcpResult> {
    switch (message.method) {
      case 'server/discover':
        return this.discover()
      case 'tools/list':
        return this.listTools(message.params)
      case 'tools/call':
        return this.callTool(message.params, container)
      default:
        throw McpError.methodNotFound(message.method)
    }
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

  private listTools(params: Record<string, unknown>): IMcpListToolsResult {
    // The whole list fits in one page, so this server never hands out a
    // cursor: any cursor a client sends is one it did not get from us.
    if (params.cursor !== undefined) {
      throw McpError.invalidParams('Invalid params: unknown cursor')
    }
    return {
      resultType: 'complete',
      tools: this.tools,
      ttlMs: this.ttlMs,
      cacheScope: this.cacheScope,
      _meta: this.resultMeta(),
    }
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
    const invocation = await invoker.invoke(name, args ?? {})
    return {
      resultType: 'complete',
      content: [{ type: 'text', text: invocation.text }],
      ...(invocation.isError ? { isError: true } : {}),
      _meta: this.resultMeta(),
    }
  }
}
