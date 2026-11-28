import { type IMcpClientCapabilities, type IMcpImplementation, type McpRequestId } from './protocol'

export interface IMcpRequestContextInit {
  requestId: McpRequestId
  method: string
  protocolVersion: string
  clientCapabilities: IMcpClientCapabilities
  clientInfo?: IMcpImplementation
  /** `_meta.progressToken`, when the client asked for progress. */
  progressToken?: string | number
  /** Aborts when the client cancels the request (closes the stream, or `notifications/cancelled`). */
  signal: AbortSignal
  /** Sends a notification about this request to the client, on the request's own stream. */
  notify: (method: string, params: Record<string, unknown>) => void
}

export interface IMcpProgressOptions {
  /** Total amount of work, if known. */
  total?: number
  /** Human-readable description of the current step. */
  message?: string
}

/**
 * The MCP request being served. Registered in the per-request container, so
 * a tool (or anything it depends on) can inject it to learn who is calling,
 * report progress, and stop when the client cancels. Every request carries
 * all of this — the protocol keeps no session, so never cache it across
 * requests.
 */
export class McpRequestContext {
  /** JSON-RPC id of the request. */
  readonly requestId: McpRequestId
  /** JSON-RPC method, e.g. `tools/call`. */
  readonly method: string
  /** Protocol revision the client declared for this request. */
  readonly protocolVersion: string
  /** Capabilities the client declared for this request. */
  readonly clientCapabilities: IMcpClientCapabilities
  /** Self-reported client identity. For display and logs only, never for security decisions. */
  readonly clientInfo?: IMcpImplementation
  /** Token the client sent to receive progress; undefined when it did not ask. */
  readonly progressToken?: string | number
  /**
   * Aborts when the client cancels the request. Pass it to `fetch`, database
   * drivers or anything else that accepts a signal, or check `cancelled`
   * between steps of a long job: the client will not read the result.
   */
  readonly signal: AbortSignal

  private readonly notify: IMcpRequestContextInit['notify']
  private lastProgress = Number.NEGATIVE_INFINITY

  constructor(init: IMcpRequestContextInit) {
    this.requestId = init.requestId
    this.method = init.method
    this.protocolVersion = init.protocolVersion
    this.clientCapabilities = init.clientCapabilities
    this.clientInfo = init.clientInfo
    this.progressToken = init.progressToken
    this.signal = init.signal
    this.notify = init.notify
  }

  /** Whether the client cancelled the request. */
  get cancelled(): boolean {
    return this.signal.aborted
  }

  /**
   * Report progress on this request (`notifications/progress`). A no-op when
   * the client did not ask for progress or already cancelled. `progress`
   * must grow with each call; values that do not are dropped.
   */
  progress(progress: number, options: IMcpProgressOptions = {}): void {
    if (this.progressToken === undefined || this.signal.aborted) return
    if (!(progress > this.lastProgress)) return
    this.lastProgress = progress
    this.notify('notifications/progress', {
      progressToken: this.progressToken,
      progress,
      ...(options.total !== undefined ? { total: options.total } : {}),
      ...(options.message ? { message: options.message } : {}),
    })
  }
}
