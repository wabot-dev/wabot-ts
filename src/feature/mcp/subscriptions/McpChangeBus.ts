import { singleton } from '@/core/injection'
import { Logger } from '@/core/logger'

const logger = new Logger('wabot:mcp')

/** A change that open `subscriptions/listen` streams may have to report. */
export type IMcpChange =
  | { type: 'resource-updated'; uri: string }
  /** `server` is the endpoint path of one server; absent means every server. */
  | { type: 'resources-list-changed'; server?: string }
  /**
   * What `tools/list` returns changed for one caller: `subject` as the
   * server's authorization names them (`IMcpAuthorization.subject`), absent
   * for everyone. Only servers whose authorization hides tools send it.
   */
  | { type: 'tools-list-changed'; server?: string; subject?: string }

export type McpChangeListener = (change: IMcpChange) => void

/**
 * Carries resource changes from where they happen (`McpNotifier`) to the
 * `subscriptions/listen` streams. This default works within one process;
 * with `DATABASE_URL` the runner swaps in `PgMcpChangeBus`, which uses
 * Postgres LISTEN/NOTIFY so a change made on one instance reaches the
 * streams every instance holds.
 */
@singleton()
export class McpChangeBus {
  private readonly listeners = new Set<McpChangeListener>()

  /** Deliver `change` to every listener (on every instance, for shared backends). */
  async publish(change: IMcpChange): Promise<void> {
    this.deliver(change)
  }

  /**
   * Receive every change from now on. Resolves once delivery is guaranteed
   * (a shared backend is listening), with the function that stops it.
   */
  async subscribe(listener: McpChangeListener): Promise<() => void> {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Listeners currently subscribed in this process (diagnostics). */
  get listenerCount(): number {
    return this.listeners.size
  }

  protected deliver(change: IMcpChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(change)
      } catch (err) {
        logger.error('MCP change listener failed', err)
      }
    }
  }
}
