import { type IConstructor } from '@/core/generics'
import {
  clientElicitationModes,
  elicitationSchema,
  McpCapabilityRequired,
  McpInputRequired,
  McpInputRound,
  type McpElicitationMode,
  parseElicitedContent,
} from './McpInput'
import {
  type IMcpClientCapabilities,
  type IMcpImplementation,
  type IMcpInputRequest,
  type McpElicitAction,
  type McpRequestId,
} from './protocol'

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
  /** Answers carried over from earlier rounds of this request. Default: none. */
  input?: McpInputRound
}

export interface IMcpElicitOptions {
  /** Why the user is asked, shown with the form. */
  message: string
  /**
   * Identifies the question across rounds. Defaults to its position in the
   * request (`input-1`, `input-2`, …), which is enough while the questions
   * asked do not depend on data that can change between rounds.
   */
  key?: string
}

export interface IMcpElicitUrlOptions extends IMcpElicitOptions {
  /** The page the user opens (HTTPS, never pre-authenticated, no personal data in it). */
  url: string
}

/** What the user did with a form: its validated content when they accepted it. */
export type McpElicitation<T> =
  { action: 'accept'; content: T } | { action: 'decline' | 'cancel'; content?: undefined }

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

  /** Inputs of this request: answers carried over and questions asked. */
  readonly input: McpInputRound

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
    this.input = init.input ?? new McpInputRound()
  }

  /** Whether the client can show the user an elicitation of this mode. */
  canElicit(mode: McpElicitationMode = 'form'): boolean {
    return clientElicitationModes(this.clientCapabilities).has(mode)
  }

  /**
   * Ask the user to fill a form built from `model` (its validators and
   * `@description`s). Allowed in tools, prompts and resource reads.
   *
   * There is no session: the first time, the request stops here and the
   * client gets the form; it retries the same request with the answer, and
   * the method runs again from the start — so this call resolves with what
   * the user did. Code before it runs once per round: keep side effects
   * after the questions. Several calls inside one `Promise.all` go out
   * together.
   *
   * Never ask for passwords, API keys, tokens or payment data in a form
   * (use {@link elicitUrl}). Fails with `-32021` when the client cannot
   * elicit: check {@link canElicit} first to offer something else.
   */
  async elicit<T>(model: IConstructor<T>, options: IMcpElicitOptions): Promise<McpElicitation<T>> {
    const request: IMcpInputRequest = {
      method: 'elicitation/create',
      params: { mode: 'form', message: options.message, requestedSchema: elicitationSchema(model) },
    }
    const { key, result } = this.ask('form', request, options.key)
    if (result.action !== 'accept') return { action: result.action }
    const content = parseElicitedContent(model, result.content)
    if (content === undefined) {
      // Not what was asked for: ask again rather than act on it.
      this.input.reject(key, request)
      throw new McpInputRequired()
    }
    return { action: 'accept', content }
  }

  /**
   * Send the user to a page of yours, for what must not pass through the
   * client (credentials, payments, third-party OAuth). Resolves with
   * whether they agreed to open it — not whether they finished: check your
   * own state for that, and ask again with another `key` if they did not.
   * The page must verify that whoever opens it is the user who was asked.
   */
  async elicitUrl(options: IMcpElicitUrlOptions): Promise<McpElicitAction> {
    if (!URL.canParse(options.url)) {
      throw new Error(`elicitUrl: '${options.url}' is not a valid URL`)
    }
    const request: IMcpInputRequest = {
      method: 'elicitation/create',
      params: { mode: 'url', message: options.message, url: options.url },
    }
    return this.ask('url', request, options.key).result.action
  }

  private ask(mode: McpElicitationMode, request: IMcpInputRequest, key?: string) {
    if (!this.canElicit(mode)) {
      throw new McpCapabilityRequired({ elicitation: { [mode]: {} } })
    }
    const asked = this.input.answer(request, key)
    if (!asked.result) throw new McpInputRequired()
    return { key: asked.key, result: asked.result }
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
