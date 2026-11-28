import { container } from '@/core/injection'
import { type McpToolVisibility } from '../app/appProtocol'
import { isWidget, type WidgetComponent } from '../app/widget'
import { McpServerMetadataStore } from './McpServerMetadataStore'

export interface IMcpWidgetToolOptions {
  /**
   * Who may call the tool: the model, the widget (`app`), or both (default).
   * `['app']` hides it from the model — for actions only the view triggers,
   * like a refresh button. Clients that cannot render widgets never see
   * app-only tools.
   */
  visibility?: McpToolVisibility[]
}

/**
 * Show a widget (MCP App view) with this tool's result. Goes on a tool
 * function of a `@tools` class, next to its `@description`; MCP hosts that
 * render apps load the widget and hand it the tool's input and result.
 *
 * ```typescript
 * import OrderCard from './OrderCard.widget'
 *
 * @description('Show an order')
 * @toolOptions({ returns: OrderView })
 * @mcpWidget(OrderCard)
 * findOrder(args: FindOrderArgs) { ... }
 * ```
 */
export function mcpWidget(widget: WidgetComponent, options: IMcpWidgetToolOptions = {}) {
  return function (target: object, propertyKey: string | symbol) {
    if (!isWidget(widget)) {
      throw new Error(
        `@mcpWidget on ${target.constructor.name}.${propertyKey.toString()}: expected the default export of a *.widget.tsx file (defineWidget)`,
      )
    }
    container.resolve(McpServerMetadataStore).saveToolWidget({
      toolConstructor: target.constructor,
      functionName: propertyKey.toString(),
      widget,
      visibility: options.visibility,
    })
  }
}
