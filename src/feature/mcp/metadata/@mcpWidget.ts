import { container } from '@/core/injection'
import {
  type IMcpLiveOptions,
  type IMcpLiveTiming,
  MCP_LIVE_DEFAULTS,
  type McpToolVisibility,
} from '../app/appProtocol'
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
  /**
   * Keep the open view current: it calls this tool again (same arguments)
   * every few seconds and re-renders when the result changed — fast while
   * things change, slower after a quiet while, paused while the page is
   * hidden. The tool must be `@toolOptions({ readOnly: true })`. Use it on
   * the one tool that shows a thing, so the copy the person keeps open
   * follows the changes other tools make.
   */
  live?: boolean | IMcpLiveOptions
}

function liveTiming(where: string, live: boolean | IMcpLiveOptions | undefined) {
  if (!live) return undefined
  const timing: IMcpLiveTiming = { ...MCP_LIVE_DEFAULTS, ...(live === true ? {} : live) }
  for (const key of ['everyMs', 'slowEveryMs'] as const) {
    if (!(timing[key] >= 1_000)) {
      throw new Error(
        `${where}: live.${key} must be at least 1000 ms — every call goes through the host`,
      )
    }
  }
  return timing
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
    const where = `@mcpWidget on ${target.constructor.name}.${propertyKey.toString()}`
    if (options.live && options.visibility && !options.visibility.includes('app')) {
      throw new Error(
        `${where}: a live view calls the tool itself, so visibility must include 'app'`,
      )
    }
    container.resolve(McpServerMetadataStore).saveToolWidget({
      toolConstructor: target.constructor,
      functionName: propertyKey.toString(),
      widget,
      visibility: options.visibility,
      live: liveTiming(where, options.live),
    })
  }
}
