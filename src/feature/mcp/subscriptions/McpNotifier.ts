import { type IConstructor } from '@/core/generics'
import { singleton } from '@/core/injection'
import { McpServerMetadataStore } from '../metadata'
import { McpChangeBus } from './McpChangeBus'

/**
 * Tells subscribed MCP clients that something changed, so they read it
 * again. Inject it wherever the change happens — a REST endpoint, a command
 * handler, a tool — and call it after the change is saved. With Postgres
 * the notice reaches clients connected to any instance.
 *
 * Notifications are hints: they carry no data, a client that missed one
 * re-reads when it reconnects, and an extra one only costs a re-read.
 */
@singleton()
export class McpNotifier {
  constructor(
    private readonly bus: McpChangeBus,
    private readonly store: McpServerMetadataStore,
  ) {}

  /** The resource at `uri` changed: clients subscribed to it re-read it. */
  async resourceUpdated(uri: string): Promise<void> {
    await this.bus.publish({ type: 'resource-updated', uri })
  }

  /**
   * What `resources/list` returns changed (an `@mcpResourceList` gained or
   * lost items): clients listening for it list again. Pass the server class
   * to notify only that server's clients.
   */
  async resourcesListChanged(server?: IConstructor<any>): Promise<void> {
    const path = server ? (this.store.getServerMetadata(server).config.path ?? '/mcp') : undefined
    await this.bus.publish(
      path === undefined
        ? { type: 'resources-list-changed' }
        : { type: 'resources-list-changed', server: path },
    )
  }
}
