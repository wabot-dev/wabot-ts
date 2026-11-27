import { type IMcpClientCapabilities, type IMcpImplementation, type McpRequestId } from './protocol'

/**
 * The MCP request being served. Registered in the per-request container, so
 * a tool (or anything it depends on) can inject it to learn who is calling
 * and what the client supports. Every request carries all of this — the
 * protocol keeps no session, so never cache it across requests.
 */
export class McpRequestContext {
  constructor(
    /** JSON-RPC id of the request. */
    readonly requestId: McpRequestId,
    /** JSON-RPC method, e.g. `tools/call`. */
    readonly method: string,
    /** Protocol revision the client declared for this request. */
    readonly protocolVersion: string,
    /** Capabilities the client declared for this request. */
    readonly clientCapabilities: IMcpClientCapabilities,
    /** Self-reported client identity. For display and logs only, never for security decisions. */
    readonly clientInfo?: IMcpImplementation,
  ) {}
}
