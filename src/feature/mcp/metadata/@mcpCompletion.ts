import { container } from '@/core/injection'
import { McpServerMetadataStore } from './McpServerMetadataStore'

/**
 * Suggests values for an argument while the user types it: a variable of an
 * `@mcpResourceTemplate` or an argument of an `@mcpPrompt`, both named by
 * their method. The method receives what the user typed so far and the
 * values already chosen for the other arguments, and returns the matches
 * best first — `string[]`, or `{ values, total?, hasMore? }`; only the
 * first 100 are sent. Stack it to complete several arguments with one
 * method (`context.argument` tells which).
 *
 * Arguments declared with `@isIn([...])` or `@isBoolean()` complete by
 * themselves; this is for values that live in your data.
 *
 * ```typescript
 * @mcpCompletion('order', 'id')
 * async orderIds(value: string) {
 *   const orders = await this.orders.findByCustomerId(this.auth.require().userId, { limit: 20 })
 *   return orders.items.map((o) => o.id).filter((id) => id.startsWith(value))
 * }
 * ```
 */
export function mcpCompletion(target: string, argument: string) {
  return function (proto: object, propertyKey: string | symbol) {
    container.resolve(McpServerMetadataStore).saveMemberMetadata({
      constructor: proto.constructor,
      functionName: propertyKey.toString(),
      kind: 'completion',
      options: { refs: [{ target, argument }] },
    })
  }
}
