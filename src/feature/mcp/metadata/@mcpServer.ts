import { type IConstructor } from '@/core/generics'
import { container, injectable } from '@/core/injection'
import { type IMcpServerConfig } from './IMcpServerConfig'
import { McpServerMetadataStore } from './McpServerMetadataStore'

/**
 * Expose `@tools` classes over the Model Context Protocol (Streamable HTTP,
 * revision 2026-07-28). The runner mounts the endpoint on the app's HTTP
 * server. Guards and other middlewares go on the class and run for every
 * request:
 *
 * ```typescript
 * @mcpServer({ path: '/mcp', version: '1.0.0', tools: [OrdersTools] })
 * @jwtGuard()
 * @rateLimit({ limit: 120, windowSeconds: 60 })
 * export class ShopMcpServer {}
 * ```
 */
export function mcpServer(config: IMcpServerConfig = {}) {
  return function (target: IConstructor<any>) {
    container.resolve(McpServerMetadataStore).saveServerMetadata({ constructor: target, config })
    injectable()(target)
  }
}
