import { singleton } from '@/core/injection'
import { ShutdownManager } from '@/core/lifecycle'
import { Logger } from '@/core/logger'
import { type IMcpChange, McpChangeBus, type McpChangeListener } from '@/feature/mcp'
import { type Notification, Pool, type PoolClient } from 'pg'

const CHANNEL = 'wabot_mcp_changes'
/** NOTIFY payloads are limited to 8000 bytes. */
const MAX_PAYLOAD_BYTES = 7900
const MAX_RETRY_MS = 30_000

const logger = new Logger('wabot:mcp')

function isChange(value: any): value is IMcpChange {
  return (
    (value?.type === 'resource-updated' && typeof value.uri === 'string') ||
    (value?.type === 'resources-list-changed' &&
      (value.server === undefined || typeof value.server === 'string')) ||
    (value?.type === 'tools-list-changed' &&
      (value.server === undefined || typeof value.server === 'string') &&
      (value.subject === undefined || typeof value.subject === 'string'))
  )
}

/**
 * `McpChangeBus` over Postgres LISTEN/NOTIFY: a change published on any
 * instance reaches the `subscriptions/listen` streams of every instance
 * sharing the database. One pooled connection is held for LISTEN while any
 * stream is open in this process; it reconnects with backoff if dropped
 * (changes during the gap are lost — clients re-read when they reconnect).
 */
@singleton()
export class PgMcpChangeBus extends McpChangeBus {
  private client?: PoolClient
  private connecting?: Promise<void>
  private retryMs = 1000
  private retry?: ReturnType<typeof setTimeout>
  private stopped = false

  constructor(
    private readonly pool: Pool,
    shutdown: ShutdownManager,
  ) {
    super()
    shutdown.register({ name: 'MCP change bus', phase: 'close', run: () => this.stop() })
  }

  override async publish(change: IMcpChange): Promise<void> {
    const payload = JSON.stringify(change)
    if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) {
      throw new Error(
        `MCP change too large to send through Postgres NOTIFY: ${payload.slice(0, 80)}…`,
      )
    }
    // Every listening session gets it, this process's own included.
    await this.pool.query('SELECT pg_notify($1, $2)', [CHANNEL, payload])
  }

  override async subscribe(listener: McpChangeListener): Promise<() => void> {
    const unsubscribe = await super.subscribe(listener)
    try {
      await this.listen()
    } catch (err) {
      unsubscribe()
      throw err
    }
    return () => {
      unsubscribe()
      if (this.listenerCount === 0) void this.release()
    }
  }

  /** Make sure this process LISTENs (one connection, opened on first use). */
  private listen(): Promise<void> {
    if (this.client) return Promise.resolve()
    if (!this.connecting) {
      this.connecting = this.connect().finally(() => {
        this.connecting = undefined
      })
    }
    return this.connecting
  }

  private async connect(): Promise<void> {
    const client = await this.pool.connect()
    client.on('notification', (message: Notification) => this.onNotification(message))
    client.on('error', (err: Error) => this.onConnectionLost(client, err))
    try {
      await client.query(`LISTEN ${CHANNEL}`)
    } catch (err) {
      client.release(err as Error)
      throw err
    }
    this.client = client
    this.retryMs = 1000
  }

  private onNotification(message: Notification): void {
    if (message.channel !== CHANNEL || !message.payload) return
    let change: unknown
    try {
      change = JSON.parse(message.payload)
    } catch {
      return
    }
    if (isChange(change)) this.deliver(change)
  }

  private onConnectionLost(client: PoolClient, err: Error): void {
    if (this.client !== client) return
    this.client = undefined
    client.release(err)
    if (this.stopped || this.listenerCount === 0) return
    logger.warn(`MCP change bus lost its Postgres connection; retrying in ${this.retryMs}ms`, err)
    this.scheduleRetry()
  }

  private scheduleRetry(): void {
    clearTimeout(this.retry)
    this.retry = setTimeout(() => {
      if (this.stopped || this.listenerCount === 0) return
      this.listen().catch((err) => {
        logger.warn('MCP change bus could not LISTEN on Postgres', err)
        this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS)
        this.scheduleRetry()
      })
    }, this.retryMs)
    this.retry.unref?.()
  }

  /** Give the LISTEN connection back once no stream needs it. */
  private async release(): Promise<void> {
    await this.connecting?.catch(() => {})
    const client = this.client
    if (!client || this.listenerCount > 0) return
    this.client = undefined
    try {
      await client.query(`UNLISTEN ${CHANNEL}`)
      client.release()
    } catch (err) {
      client.release(err as Error)
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.retry)
    const client = this.client
    this.client = undefined
    if (!client) return
    try {
      await client.query(`UNLISTEN ${CHANNEL}`)
      client.release()
    } catch (err) {
      client.release(err as Error)
    }
  }
}
