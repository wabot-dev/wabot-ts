import { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { singleton } from '@/core/injection'
import { HttpServerProvider } from './HttpServerProvider'

export interface IWebSocketRouteOptions {
  /** The biggest message to accept, in bytes; a bigger one closes the connection. */
  maxPayload: number
}

interface IWebSocketRoute {
  server: WebSocketServer
  onConnection: (socket: WebSocket, req: IncomingMessage) => void
}

/**
 * Plain WebSocket endpoints on the app's HTTP server, by path. One listener for
 * all of them: with one each, two on the same path would both take the
 * connection. Socket.IO has its own, on its own path.
 *
 * @internal
 */
@singleton()
export class WebSocketRoutes {
  private routes = new Map<string, IWebSocketRoute>()
  private attachedTo: Server | null = null

  constructor(private httpServerProvider: HttpServerProvider) {}

  /**
   * Serve a path, or with a `/` at the end what is right under it (`/calls/`
   * takes `/calls/1`). Throws if it is taken. Returns how to stop taking
   * connections on it.
   */
  add(
    path: string,
    options: IWebSocketRouteOptions,
    onConnection: IWebSocketRoute['onConnection'],
  ): () => void {
    if (this.routes.has(path)) {
      throw new Error(`Two WebSocket endpoints use the path ${path}: give each one its own`)
    }
    const server = new WebSocketServer({ noServer: true, maxPayload: options.maxPayload })
    this.routes.set(path, { server, onConnection })
    this.attach()
    return () => {
      this.routes.delete(path)
    }
  }

  private attach(): void {
    const httpServer = this.httpServerProvider.getHttpServer()
    if (this.attachedTo === httpServer) return
    this.attachedTo = httpServer
    httpServer.on('upgrade', (req, socket, head) => this.upgrade(httpServer, req, socket, head))
  }

  private upgrade(httpServer: Server, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    // Not `new URL()`: it throws on a target like `//`, and nothing catches it here.
    const path = (req.url ?? '').split('?')[0]
    const route = this.routes.get(path) ?? this.routes.get(path.slice(0, path.lastIndexOf('/') + 1))
    if (route) {
      route.server.handleUpgrade(req, socket, head, (ws) => route.onConnection(ws, req))
    } else if (httpServer.listenerCount('upgrade') === 1) {
      // Nobody else will answer it, and it would stay open.
      socket.on('error', () => {})
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    }
  }
}
