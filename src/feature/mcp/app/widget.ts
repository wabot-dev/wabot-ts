import { type IMcpWidgetCsp, type IMcpWidgetPermissions } from './appProtocol'

/**
 * Marker on components wrapped with {@link defineWidget}. `Symbol.for`, so the
 * server (which imports the widget module to reference it) and the build agree
 * on it whatever copy of the framework each one loaded.
 */
export const WIDGET_MARKER = Symbol.for('wabot.mcp.widget')

export interface IWidgetOptions {
  /** Title of the UI resource. Defaults to the widget name. */
  title?: string
  /** What the view shows. */
  description?: string
  /** Origins the view may reach; the host blocks everything else. Default: none. */
  csp?: IMcpWidgetCsp
  /** Browser permissions the view asks for. */
  permissions?: IMcpWidgetPermissions
  /** Dedicated sandbox origin, in the format a specific host documents. */
  domain?: string
  /** Ask the host for a visible border and background (`true`) or none (`false`). */
  prefersBorder?: boolean
  /**
   * The view sends files to upload links (`uploadFile`): the app's public
   * origin (`WABOT_PUBLIC_URL`) is added to `csp.connectDomains`.
   */
  uploads?: boolean
}

export interface IWidgetMeta {
  /** The component rendered inside the host's iframe. */
  component: (props: any) => any
  options: IWidgetOptions
  /** Widget name, from its `*.widget.tsx` file; stamped by discovery or the build. */
  name?: string
  /** Absolute path of the widget's source module, for bundling on demand (dev, tests). */
  importPath?: string
  /** The finished HTML document, embedded by the production build. */
  html?: string
}

export interface WidgetComponent<P = any> {
  (props: P): any
  [WIDGET_MARKER]: IWidgetMeta
}

/**
 * Declare an MCP App view: an interactive component the host (Claude,
 * ChatGPT, …) renders in a sandboxed iframe next to a tool result. Must be
 * the default export of a `*.widget.tsx` file, whose name becomes the
 * widget's name. Link it to tools with `@mcpWidget(...)`.
 *
 * ```tsx
 * // OrderCard.widget.tsx
 * import { defineWidget, useToolResult } from '@wabot-dev/framework/ui'
 *
 * function OrderCard() {
 *   const result = useToolResult<OrderView>()
 *   if (!result) return <p>Loading…</p>
 *   return <h2>Order {result.structuredContent?.id}</h2>
 * }
 *
 * export default defineWidget(OrderCard, { prefersBorder: true })
 * ```
 */
export function defineWidget<P>(
  component: (props: P) => any,
  options: IWidgetOptions = {},
): WidgetComponent<P> {
  const wrapped = ((props: P) => component(props)) as WidgetComponent<P>
  wrapped[WIDGET_MARKER] = { component, options }
  ;(wrapped as any).displayName = component.name || 'Widget'
  return wrapped
}

export function getWidgetMeta(value: unknown): IWidgetMeta | undefined {
  return typeof value === 'function'
    ? (value as Partial<WidgetComponent>)[WIDGET_MARKER]
    : undefined
}

export function isWidget(value: unknown): value is WidgetComponent {
  return getWidgetMeta(value) !== undefined
}

/**
 * The widget's name: the one stamped from its file, else the component's
 * function name (what tests get when they skip discovery).
 */
export function widgetName(widget: WidgetComponent): string {
  const meta = widget[WIDGET_MARKER]
  return meta.name ?? meta.component.name ?? ''
}

/** Stamp what the production build produced. Called by the generated build module. */
export function setWidgetBuild(widget: unknown, build: { name: string; html: string }): void {
  const meta = getWidgetMeta(widget)
  if (meta) {
    meta.name = build.name
    meta.html = build.html
  }
}

/** Stamp a discovered widget's name and source path. */
export function setWidgetSource(
  widget: unknown,
  source: { name: string; importPath: string },
): void {
  const meta = getWidgetMeta(widget)
  if (meta) {
    meta.name = source.name
    meta.importPath = source.importPath
  }
}
