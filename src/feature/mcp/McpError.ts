import { type IMcpClientCapabilities, MCP_ERROR, MCP_SUPPORTED_VERSIONS } from './protocol'

export interface IMcpErrorOptions {
  code: number
  message: string
  data?: unknown
  /** HTTP status for the Streamable HTTP transport. Defaults to 200. */
  httpStatus?: number
}

/**
 * A JSON-RPC error answered to the client. Thrown anywhere while handling a
 * request; the transport turns it into the error response.
 */
export class McpError extends Error {
  readonly code: number
  readonly data?: unknown
  readonly httpStatus: number

  constructor(options: IMcpErrorOptions) {
    super(options.message)
    this.name = 'McpError'
    this.code = options.code
    this.data = options.data
    this.httpStatus = options.httpStatus ?? 200
  }

  static invalidRequest(message: string): McpError {
    return new McpError({ code: MCP_ERROR.invalidRequest, message, httpStatus: 400 })
  }

  /** `-32602`. Pass `httpStatus: 400` for errors the spec ties to that status. */
  static invalidParams(message: string, httpStatus = 200): McpError {
    return new McpError({ code: MCP_ERROR.invalidParams, message, httpStatus })
  }

  /** `-32602` with the URI, as the spec asks for a resource that does not exist. */
  static resourceNotFound(uri: string): McpError {
    return new McpError({
      code: MCP_ERROR.invalidParams,
      message: 'Resource not found',
      data: { uri },
    })
  }

  static methodNotFound(method: string): McpError {
    return new McpError({
      code: MCP_ERROR.methodNotFound,
      message: `Method not found: ${method}`,
      httpStatus: 404,
    })
  }

  static headerMismatch(message: string): McpError {
    return new McpError({
      code: MCP_ERROR.headerMismatch,
      message: `Header mismatch: ${message}`,
      httpStatus: 400,
    })
  }

  /** `-32021`: handling the request needs a capability the client did not declare. */
  static missingClientCapability(
    requiredCapabilities: IMcpClientCapabilities,
    message: string,
  ): McpError {
    return new McpError({
      code: MCP_ERROR.missingRequiredClientCapability,
      message,
      data: { requiredCapabilities },
      httpStatus: 400,
    })
  }

  static unsupportedProtocolVersion(requested: string): McpError {
    return new McpError({
      code: MCP_ERROR.unsupportedProtocolVersion,
      message: `Unsupported protocol version: this server speaks ${MCP_SUPPORTED_VERSIONS.join(', ')}`,
      data: { supported: [...MCP_SUPPORTED_VERSIONS], requested },
      httpStatus: 400,
    })
  }
}
