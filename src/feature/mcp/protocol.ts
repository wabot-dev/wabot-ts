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
  description?: string
  inputSchema: { type: 'object'; [key: string]: unknown }
  outputSchema?: Record<string, unknown>
  annotations?: IMcpToolAnnotations
  _meta?: Record<string, unknown>
}

export interface IMcpTextContent {
  type: 'text'
  text: string
}

export type IMcpContentBlock = IMcpTextContent

/** Fields every result carries in this revision. */
export interface IMcpResult {
  resultType: 'complete'
  _meta?: Record<string, unknown>
  [key: string]: unknown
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

export interface IMcpJsonRpcError {
  code: number
  message: string
  data?: unknown
}

export interface IMcpJsonRpcResponse {
  jsonrpc: '2.0'
  id?: McpRequestId
  result?: IMcpResult
  error?: IMcpJsonRpcError
}
