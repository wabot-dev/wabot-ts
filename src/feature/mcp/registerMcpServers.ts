import { type Express, json, type NextFunction, type Request, type Response } from 'express'

import { type IConstructor } from '@/core/generics'
import { container, Container, type DependencyContainer } from '@/core/injection'
import { Logger, runWithLogContext } from '@/core/logger'
import { withPropagatedContext, withSpan } from '@/core/observability'
import { ExpressProvider } from '@/feature/express'
import { EXPRESS_REQ, EXPRESS_RES } from '@/feature/rest-controller'
import { assertHeaderMatches } from './headers'
import { McpError } from './McpError'
import { McpAuthError } from './auth/McpAuthError'
import { McpRequestContext } from './McpRequestContext'
import { type IMcpListenStream, type IMcpMessage, McpServerRuntime } from './McpServerRuntime'
import { mountUploads } from '@/feature/upload/mountUploads'
import { type IMcpJsonRpcResponse, MCP_ERROR, MCP_HEADERS, type McpRequestId } from './protocol'

export interface IRegisterMcpServersOptions {
  /** Container the per-request child containers derive from. */
  baseContainer?: DependencyContainer
  /** Express provider to mount the endpoints on. */
  expressProvider?: ExpressProvider
  /** esbuild aliases for bundling widgets on demand (in-repo development). */
  widgetAlias?: Record<string, string>
}

/** Methods whose `Mcp-Name` header mirrors a body field. */
const NAME_SOURCE: Record<string, 'name' | 'uri'> = {
  'tools/call': 'name',
  'prompts/get': 'name',
  'resources/read': 'uri',
}

const logger = new Logger('wabot:mcp')

/**
 * Mount `@mcpServer` classes on Express without opening the port (the split
 * `createMcpHarness` and the project runner use). Each server gets one
 * Streamable HTTP endpoint (revision 2026-07-28: stateless, POST only).
 */
export function registerMcpServers(
  servers: IConstructor<any>[],
  options: IRegisterMcpServersOptions = {},
): ExpressProvider {
  const baseContainer = options.baseContainer ?? container
  const expressProvider = options.expressProvider ?? baseContainer.resolve(ExpressProvider)
  const app = expressProvider.getExpress()
  // Tools hand out upload links (Uploads.create): the route they point to.
  mountUploads(app, baseContainer)

  const paths = new Map<string, string>()
  for (const ctor of servers) {
    const runtime = new McpServerRuntime(ctor, baseContainer, { widgetAlias: options.widgetAlias })
    const previous = paths.get(runtime.path)
    if (previous) {
      throw new Error(`@mcpServer ${ctor.name} and ${previous} both use the path '${runtime.path}'`)
    }
    paths.set(runtime.path, ctor.name)
    mountStreamableHttp(app, runtime, baseContainer)
    logger.info(`MCP server ${runtime.serverInfo.name} at POST ${runtime.path}`)
  }
  return expressProvider
}

/** Mount the servers and open the HTTP port. */
export function runMcpServers(
  servers: IConstructor<any>[],
  options: Pick<IRegisterMcpServersOptions, 'widgetAlias'> = {},
): void {
  registerMcpServers(servers, options).listen()
}

function mountStreamableHttp(
  app: Express,
  runtime: McpServerRuntime,
  baseContainer: DependencyContainer,
): void {
  // RFC 9728 protected-resource metadata: public, readable from any origin.
  if (runtime.authorization) {
    runtime.authorization.mount?.(app)
    const metadata = runtime.authorization.metadata
    for (const metadataPath of runtime.authorization.metadataPaths) {
      app.get(metadataPath, (_req: Request, res: Response) => {
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Cache-Control', 'public, max-age=3600')
        res.json(metadata)
      })
    }
  }

  const allowedOrigins = runtime.config.allowedOrigins ?? []
  const originAllowed = (origin: string | undefined) =>
    origin === undefined || allowedOrigins.includes('*') || allowedOrigins.includes(origin)

  // Origin validation (DNS-rebinding protection) and CORS for allowed browsers.
  const checkOrigin = (req: Request, res: Response, next: NextFunction) => {
    const origin = req.get('origin')
    if (!originAllowed(origin)) {
      sendJsonRpc(res, 403, errorBody(undefined, MCP_ERROR.invalidRequest, 'Forbidden origin'))
      return
    }
    if (origin !== undefined) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate')
    }
    next()
  }

  app.options(runtime.path, checkOrigin, (req, res) => {
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
    const requested = req.get('access-control-request-headers')
    if (requested) res.setHeader('Access-Control-Allow-Headers', requested)
    res.setHeader('Access-Control-Max-Age', '600')
    res.status(204).end()
  })

  app.post(
    runtime.path,
    checkOrigin,
    json({ limit: runtime.config.bodyLimit ?? '4mb' }),
    (err: any, _req: Request, res: Response, next: NextFunction) => {
      if (err?.type === 'entity.parse.failed') {
        sendJsonRpc(res, 400, errorBody(undefined, MCP_ERROR.parseError, 'Parse error'))
      } else if (err?.type === 'entity.too.large') {
        sendJsonRpc(res, 413, errorBody(undefined, MCP_ERROR.invalidRequest, 'Request too large'))
      } else {
        next(err)
      }
    },
    (req: Request, res: Response) =>
      runWithLogContext({ method: req.method, path: req.path }, () =>
        handlePost(req, res, runtime, baseContainer),
      ),
  )

  // No sessions, no GET stream, no DELETE in this revision.
  app.all(runtime.path, (_req, res) => {
    res.setHeader('Allow', 'POST, OPTIONS')
    res.status(405).end()
  })
}

async function handlePost(
  req: Request,
  res: Response,
  runtime: McpServerRuntime,
  baseContainer: DependencyContainer,
): Promise<void> {
  let id: McpRequestId | undefined = McpServerRuntime.readId(req.body)
  const trace: IMcpTrace = { started: Date.now(), outcome: 'ok' }
  const response = new StreamableHttpResponse(res)
  const requestContainer = baseContainer.createChildContainer()
  requestContainer.register(Container, { useValue: requestContainer })
  requestContainer.register(EXPRESS_REQ, { useValue: req })
  requestContainer.register(EXPRESS_RES, { useValue: res })

  try {
    // OAuth first: an unauthenticated client learns nothing about the request.
    if (runtime.authorization) {
      await runtime.authorization.authenticate(req, requestContainer)
    }

    const message = runtime.parseMessage(req.body)
    id = message.kind === 'request' ? message.id : undefined
    trace.method = message.method
    trace.target = targetOf(message)

    await runMiddlewares(req, res, runtime, requestContainer)

    if (message.kind === 'notification') {
      res.status(202).end()
      return
    }

    const meta = runtime.readMeta(message)
    trace.client = meta.clientInfo
      ? `${meta.clientInfo.name} ${meta.clientInfo.version ?? ''}`.trim()
      : undefined
    assertHeaderMatches(
      'MCP-Protocol-Version',
      header(req, MCP_HEADERS.protocolVersion),
      meta.protocolVersion,
    )
    runtime.assertSupportedVersion(meta.protocolVersion)
    assertStandardHeaders(req, message)

    requestContainer.register(McpRequestContext, {
      useValue: new McpRequestContext({
        requestId: message.id,
        method: message.method,
        protocolVersion: meta.protocolVersion,
        clientCapabilities: meta.clientCapabilities,
        clientInfo: meta.clientInfo,
        progressToken: meta.progressToken,
        signal: response.signal,
        notify: (method, params) => response.notify(method, params),
      }),
    })

    if (message.method === 'subscriptions/listen') {
      // Long-lived: answers only if the server ends it (graceful closure).
      await withPropagatedContext(meta.raw, () =>
        runtime.listen(message, requestContainer, response),
      )
      return
    }

    const toolName =
      message.method === 'tools/call' && typeof message.params.name === 'string'
        ? message.params.name
        : undefined
    const spanName = toolName ? `${message.method} ${toolName}` : message.method
    const result = await withPropagatedContext(meta.raw, () =>
      withSpan(
        spanName,
        {
          'mcp.method.name': message.method,
          'mcp.protocol.version': meta.protocolVersion,
          'jsonrpc.request.id': String(message.id),
          'gen_ai.tool.name': toolName,
        },
        () => runtime.dispatch(message, requestContainer, meta),
      ),
    )
    if ((result as { isError?: unknown }).isError === true) trace.outcome = 'tool error'
    response.send(200, { jsonrpc: '2.0', id: message.id, result })
  } catch (err) {
    trace.outcome =
      err instanceof McpAuthError || err instanceof RequestRefused
        ? `refused ${err.httpStatus}`
        : err instanceof McpError
          ? `error ${err.code}`
          : 'failed'
    if (err instanceof McpAuthError) {
      res.setHeader('WWW-Authenticate', err.wwwAuthenticate)
      response.send(
        err.httpStatus,
        errorBody(id, MCP_ERROR.requestRefused, err.message, {
          httpStatus: err.httpStatus,
          error: err.error,
        }),
      )
    } else if (err instanceof McpError) {
      response.send(err.httpStatus, errorBody(id, err.code, err.message, err.data))
    } else if (err instanceof RequestRefused) {
      const { httpStatus, code, message } = err
      if (httpStatus === 401 && !res.getHeader('WWW-Authenticate')) {
        res.setHeader('WWW-Authenticate', 'Bearer')
      }
      response.send(
        httpStatus,
        errorBody(id, MCP_ERROR.requestRefused, message, { httpStatus, ...(code ? { code } : {}) }),
      )
    } else {
      logger.error(`MCP request failed`, err)
      response.send(500, errorBody(id, MCP_ERROR.internalError, 'Internal error'))
    }
  } finally {
    logRequest(trace, runtime, requestContainer)
    requestContainer.dispose()
  }
}

interface IMcpTrace {
  started: number
  method?: string
  /** The tool, resource URI or prompt the request is about. */
  target?: string
  client?: string
  outcome: string
}

function targetOf(message: IMcpMessage): string | undefined {
  const { method, params } = message
  const key =
    method === 'tools/call' || method === 'prompts/get'
      ? 'name'
      : method === 'resources/read'
        ? 'uri'
        : undefined
  const value = key ? params[key] : undefined
  return typeof value === 'string' ? value.slice(0, 200) : undefined
}

/**
 * One line per request on `wabot:mcp:debug`: what the client asked, which
 * client, who (the authorization's subject, never an email), how long and how
 * it ended. A tool that failed is `tool error`: the call was answered.
 */
function logRequest(trace: IMcpTrace, runtime: McpServerRuntime, container: DependencyContainer) {
  let caller: string | undefined
  try {
    caller = runtime.authorization?.subject?.(container)
  } catch {
    // not authenticated
  }
  const durationMs = Date.now() - trace.started
  const what = [trace.method ?? '(unreadable)', trace.target].filter(Boolean).join(' ')
  logger.debug(`${what} → ${trace.outcome} ${durationMs}ms`, {
    method: trace.method,
    ...(trace.target ? { target: trace.target } : {}),
    ...(trace.client ? { client: trace.client } : {}),
    ...(caller ? { caller } : {}),
    durationMs,
    outcome: trace.outcome,
  })
}

/**
 * The response to one request. It starts as a plain JSON answer and turns
 * into an SSE stream the first time the handler sends a notification
 * (progress), so requests that never notify stay a single JSON object.
 * Closing the connection before the answer is the client's cancellation.
 */
class StreamableHttpResponse implements IMcpListenStream {
  private readonly abort = new AbortController()
  private streaming = false

  constructor(private readonly res: Response) {
    res.on('close', () => {
      if (!res.writableEnded) this.abort.abort()
    })
  }

  get signal(): AbortSignal {
    return this.abort.signal
  }

  private get closed(): boolean {
    return this.abort.signal.aborted || this.res.writableEnded || this.res.destroyed
  }

  notify(method: string, params: Record<string, unknown>): void {
    if (this.closed) return
    if (!this.streaming) {
      this.streaming = true
      this.res.status(200)
      this.res.setHeader('Content-Type', 'text/event-stream')
      this.res.setHeader('Cache-Control', 'no-cache, no-transform')
      this.res.setHeader('X-Accel-Buffering', 'no')
      this.res.flushHeaders()
    }
    this.writeEvent({ jsonrpc: '2.0', method, params })
  }

  /** An SSE comment: clients ignore it, proxies see traffic on an idle stream. */
  keepAlive(): void {
    if (this.closed || !this.streaming) return
    this.res.write(': keepalive\n\n')
  }

  /** The final answer: ends the stream, or is the whole JSON response. */
  send(status: number, body: IMcpJsonRpcResponse): void {
    if (this.closed) return
    if (this.streaming) {
      this.writeEvent(body)
      this.res.end()
      return
    }
    sendJsonRpc(this.res, status, body)
  }

  private writeEvent(message: unknown): void {
    this.res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`)
  }
}

/** A guard, rate limit or other middleware refused the request. */
class RequestRefused extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code?: string,
  ) {
    super(message)
  }
}

async function runMiddlewares(
  req: Request,
  res: Response,
  runtime: McpServerRuntime,
  requestContainer: DependencyContainer,
): Promise<void> {
  for (const ctor of runtime.middlewares) {
    try {
      await requestContainer.resolve(ctor).handle(req, res, requestContainer)
    } catch (err: any) {
      const httpStatus = typeof err?.httpCode === 'number' ? err.httpCode : 500
      if (httpStatus >= 500) {
        logger.error(`MCP middleware ${ctor.name} failed`, err)
        throw new RequestRefused('Internal error', 500)
      }
      throw new RequestRefused(
        err instanceof Error ? err.message : 'Request refused',
        httpStatus,
        typeof err?.code === 'string' ? err.code : undefined,
      )
    }
  }
}

function assertStandardHeaders(req: Request, message: Extract<IMcpMessage, { kind: 'request' }>) {
  assertHeaderMatches('Mcp-Method', header(req, MCP_HEADERS.method), message.method)
  const source = NAME_SOURCE[message.method]
  if (source) {
    const bodyValue = message.params[source]
    assertHeaderMatches(
      'Mcp-Name',
      header(req, MCP_HEADERS.name),
      typeof bodyValue === 'string' ? bodyValue : undefined,
      { decode: true },
    )
  }
}

function header(req: Request, name: string): string | undefined {
  return req.get(name)
}

function errorBody(
  id: McpRequestId | undefined,
  code: number,
  message: string,
  data?: unknown,
): IMcpJsonRpcResponse {
  return {
    jsonrpc: '2.0',
    ...(id !== undefined ? { id } : {}),
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  }
}

function sendJsonRpc(res: Response, status: number, body: IMcpJsonRpcResponse): void {
  res.status(status).type('application/json').send(JSON.stringify(body))
}
