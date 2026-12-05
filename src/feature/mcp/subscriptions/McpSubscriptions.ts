import { singleton } from '@/core/injection'
import { ShutdownManager } from '@/core/lifecycle'

/**
 * The `subscriptions/listen` streams open in this process. A graceful
 * shutdown ends them first (`intake` phase), each with the completion
 * result the spec asks for, so the HTTP server is not left waiting on
 * connections that never finish.
 */
@singleton()
export class McpSubscriptions {
  private readonly streams = new Set<() => void>()

  constructor(shutdown: ShutdownManager) {
    shutdown.register({ name: 'MCP subscriptions', phase: 'intake', run: () => this.closeAll() })
  }

  /** Register an open stream by the function that ends it; returns the unregister. */
  track(end: () => void): () => void {
    this.streams.add(end)
    return () => {
      this.streams.delete(end)
    }
  }

  get size(): number {
    return this.streams.size
  }

  /** End every open stream gracefully. */
  closeAll(): void {
    for (const end of [...this.streams]) end()
    this.streams.clear()
  }
}
