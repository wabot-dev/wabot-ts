/**
 * Wire-level constants and types of the Model Context Protocol, revision
 * 2026-07-28 (stateless core). Only what the server side needs.
 *
 * @see https://modelcontextprotocol.io/specification/2026-07-28
 */

/** Protocol revision this server speaks. */
export const MCP_PROTOCOL_VERSION = '2026-07-28'

/** Every revision the server accepts; requests declaring another one get `-32022`. */
export const MCP_SUPPORTED_VERSIONS: readonly string[] = [MCP_PROTOCOL_VERSION]

/** Reserved `_meta` keys. */
export const MCP_META = {
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  logLevel: 'io.modelcontextprotocol/logLevel',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
  subscriptionId: 'io.modelcontextprotocol/subscriptionId',
} as const

/** Request headers the Streamable HTTP transport mirrors from the body. */
export const MCP_HEADERS = {
  protocolVersion: 'mcp-protocol-version',
  method: 'mcp-method',
  name: 'mcp-name',
} as const

/** JSON-RPC and MCP error codes. */
export const MCP_ERROR = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  /**
   * Implementation-defined (`-32000`..`-32019`): the request was refused by
   * an HTTP-level middleware (guard, rate limit). The HTTP status says why.
   */
  requestRefused: -32000,
  headerMismatch: -32020,
  missingRequiredClientCapability: -32021,
  unsupportedProtocolVersion: -32022,
} as const

export type McpRequestId = string | number

export interface IMcpImplementation {
  name: string
  version: string
  title?: string
  description?: string
  websiteUrl?: string
}

export interface IMcpClientCapabilities {
  experimental?: Record<string, object>
  elicitation?: { form?: object; url?: object }
  extensions?: Record<string, object>
  [key: string]: unknown
}

export interface IMcpServerCapabilities {
  tools?: { listChanged?: boolean }
  resources?: { subscribe?: boolean; listChanged?: boolean }
  prompts?: { listChanged?: boolean }
  completions?: object
  extensions?: Record<string, object>
}

export interface IMcpToolAnnotations {
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

/** A tool as `tools/list` describes it. */
export interface IMcpTool {
  name: string
  title?: string
  icons?: IMcpIcon[]
  description?: string
  inputSchema: { type: 'object'; [key: string]: unknown }
  outputSchema?: Record<string, unknown>
  annotations?: IMcpToolAnnotations
  _meta?: Record<string, unknown>
}

/** Hints for the client about who a piece of content is for. */
export interface IMcpAnnotations {
  audience?: ('user' | 'assistant')[]
  /** 0 (optional) to 1 (effectively required). */
  priority?: number
  /** ISO 8601 timestamp. */
  lastModified?: string
}

export interface IMcpIcon {
  src: string
  mimeType?: string
  sizes?: string[]
  theme?: 'light' | 'dark'
}

export interface IMcpTextContent {
  type: 'text'
  text: string
  annotations?: IMcpAnnotations
}

export interface IMcpImageContent {
  type: 'image'
  /** Base64-encoded bytes. */
  data: string
  mimeType: string
  annotations?: IMcpAnnotations
}

export interface IMcpAudioContent {
  type: 'audio'
  /** Base64-encoded bytes. */
  data: string
  mimeType: string
  annotations?: IMcpAnnotations
}

export interface IMcpResourceLink {
  type: 'resource_link'
  uri: string
  name: string
  title?: string
  description?: string
  mimeType?: string
  size?: number
  annotations?: IMcpAnnotations
}

export interface IMcpTextResourceContents {
  uri: string
  mimeType?: string
  text: string
  _meta?: Record<string, unknown>
}

export interface IMcpBlobResourceContents {
  uri: string
  mimeType?: string
  /** Base64-encoded bytes. */
  blob: string
  _meta?: Record<string, unknown>
}

export type IMcpResourceContents = IMcpTextResourceContents | IMcpBlobResourceContents

export interface IMcpEmbeddedResource {
  type: 'resource'
  resource: IMcpResourceContents
  annotations?: IMcpAnnotations
}

export type IMcpContentBlock =
  IMcpTextContent | IMcpImageContent | IMcpAudioContent | IMcpResourceLink | IMcpEmbeddedResource

/** Fields every result carries in this revision. */
export interface IMcpResult {
  resultType: 'complete'
  _meta?: Record<string, unknown>
  [key: string]: unknown
}

/** A property of an elicitation form: flat strings, numbers, booleans and enums only. */
export interface IMcpElicitProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array'
  title?: string
  description?: string
  enum?: (string | number | boolean | null)[]
  format?: string
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
  items?: { type: 'string'; enum?: (string | number | boolean | null)[] }
  default?: unknown
}

export interface IMcpElicitSchema {
  type: 'object'
  properties: Record<string, IMcpElicitProperty>
  required?: string[]
}

export interface IMcpElicitFormParams {
  mode: 'form'
  message: string
  requestedSchema: IMcpElicitSchema
}

export interface IMcpElicitUrlParams {
  mode: 'url'
  message: string
  url: string
}

/** A request the client fulfils before retrying (multi round-trip requests). */
export interface IMcpInputRequest {
  method: 'elicitation/create'
  params: IMcpElicitFormParams | IMcpElicitUrlParams
}

export type McpElicitAction = 'accept' | 'decline' | 'cancel'

/** The client's answer to an `elicitation/create` input request. */
export interface IMcpElicitResult {
  action: McpElicitAction
  content?: Record<string, string | number | boolean | string[]>
}

/** "Ask the user first, then retry with the answers and this state." */
export interface IMcpInputRequiredResult {
  resultType: 'input_required'
  inputRequests?: Record<string, IMcpInputRequest>
  requestState?: string
  _meta?: Record<string, unknown>
}

/** Results clients may cache (`server/discover`, `tools/list`, …). */
export interface IMcpCacheableResult extends IMcpResult {
  ttlMs: number
  cacheScope: 'public' | 'private'
}

export interface IMcpDiscoverResult extends IMcpCacheableResult {
  supportedVersions: string[]
  capabilities: IMcpServerCapabilities
  instructions?: string
}

export interface IMcpListToolsResult extends IMcpCacheableResult {
  tools: IMcpTool[]
  nextCursor?: string
}

export interface IMcpCallToolResult extends IMcpResult {
  content: IMcpContentBlock[]
  structuredContent?: unknown
  isError?: boolean
}

/** A fixed resource as `resources/list` describes it. */
export interface IMcpResource {
  uri: string
  name: string
  title?: string
  description?: string
  mimeType?: string
  /** Size of the raw contents in bytes, if known. */
  size?: number
  annotations?: IMcpAnnotations
  icons?: IMcpIcon[]
  _meta?: Record<string, unknown>
}

/** A parameterized resource as `resources/templates/list` describes it. */
export interface IMcpResourceTemplate {
  /** RFC 6570 URI template. */
  uriTemplate: string
  name: string
  title?: string
  description?: string
  mimeType?: string
  annotations?: IMcpAnnotations
  icons?: IMcpIcon[]
  _meta?: Record<string, unknown>
}

export interface IMcpPromptArgument {
  name: string
  title?: string
  description?: string
  required?: boolean
}

/** A prompt as `prompts/list` describes it. */
export interface IMcpPrompt {
  name: string
  title?: string
  description?: string
  icons?: IMcpIcon[]
  arguments?: IMcpPromptArgument[]
  _meta?: Record<string, unknown>
}

export interface IMcpPromptMessage {
  role: 'user' | 'assistant'
  content: IMcpContentBlock
}

export interface IMcpListResourcesResult extends IMcpCacheableResult {
  resources: IMcpResource[]
  nextCursor?: string
}

export interface IMcpListResourceTemplatesResult extends IMcpCacheableResult {
  resourceTemplates: IMcpResourceTemplate[]
  nextCursor?: string
}

export interface IMcpReadResourceResult extends IMcpCacheableResult {
  contents: IMcpResourceContents[]
}

export interface IMcpListPromptsResult extends IMcpCacheableResult {
  prompts: IMcpPrompt[]
  nextCursor?: string
}

export interface IMcpGetPromptResult extends IMcpResult {
  description?: string
  messages: IMcpPromptMessage[]
}

/** What `completion/complete` completes: a prompt argument or a URI template variable. */
export type IMcpCompletionRef =
  { type: 'ref/prompt'; name: string } | { type: 'ref/resource'; uri: string }

/** Suggestions for one argument, best first: at most 100 values. */
export interface IMcpCompletion {
  values: string[]
  /** Matches in all, when more exist than the values sent. */
  total?: number
  /** Whether more matches exist than the values sent. */
  hasMore?: boolean
}

export interface IMcpCompleteResult extends IMcpResult {
  completion: IMcpCompletion
}

/** What a `subscriptions/listen` stream asks for (and what the server agreed to). */
export interface IMcpListenFilter {
  toolsListChanged?: boolean
  promptsListChanged?: boolean
  resourcesListChanged?: boolean
  /** Resource URIs to receive `notifications/resources/updated` for. */
  resourceSubscriptions?: string[]
}

export interface IMcpJsonRpcError {
  code: number
  message: string
  data?: unknown
}

export interface IMcpJsonRpcResponse {
  jsonrpc: '2.0'
  id?: McpRequestId
  result?: IMcpResult | IMcpInputRequiredResult
  error?: IMcpJsonRpcError
}
