import { container } from '@/core/injection'
import { McpServerMetadataStore } from './McpServerMetadataStore'

/**
 * OAuth scopes a tool needs, on top of the server's required scopes. A call
 * whose token lacks one gets `403 insufficient_scope` naming every scope the
 * call needs, so the client can step up its authorization and retry. Only
 * enforced by servers with `oauth`; others ignore it.
 *
 * ```typescript
 * @description('Cancel an order')
 * @mcpScopes('orders:write')
 * cancelOrder(args: CancelOrderArgs) { ... }
 * ```
 */
export function mcpScopes(...scopes: string[]) {
  return function (target: object, propertyKey: string | symbol) {
    container.resolve(McpServerMetadataStore).saveToolScopes({
      toolConstructor: target.constructor,
      functionName: propertyKey.toString(),
      scopes,
    })
  }
}
