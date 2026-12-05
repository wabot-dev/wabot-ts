import { container } from '@/core/injection'
import { type IToolOptions } from './IToolOptions'
import { ToolMetadataStore } from './ToolMetadataStore'

/**
 * Extra information about one tool function of a `@tools` class: a display
 * title, behavior hints, the model it returns and icons. Goes next to its
 * `@description`.
 *
 * ```typescript
 * @description('Look up an order by id')
 * @toolOptions({ title: 'Find order', readOnly: true, returns: OrderView })
 * async findOrder(args: FindOrderArgs): Promise<OrderView> { ... }
 * ```
 */
export function toolOptions(options: IToolOptions) {
  return function (target: object, propertyKey: string | symbol) {
    container
      .resolve(ToolMetadataStore)
      .saveToolOptions(target.constructor, propertyKey.toString(), options)
  }
}
