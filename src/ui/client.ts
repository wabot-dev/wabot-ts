// Client-safe UI entry. Resolved by the island bundler (and the package's
// "browser" export condition) so island bundles never pull in server code.
// Contains only pure/browser-safe symbols: island(), Preact primitives, hooks
// and signals. No decorators, no renderer registration, no Node imports.

export { island, getIslandMeta, isIsland, setIslandId } from '@/feature/ui-controller/island/island'
export { actionUrl, callAction } from '@/feature/ui-controller/actions'
export type { ICallActionOptions } from '@/feature/ui-controller/actions'
export { Outlet } from '@/addon/ui/preact/outlet'

// For a page measured by @analytics: when it starts, and what its visitor is remembered by.
export {
  rememberVisitor,
  startVisits,
  stopVisits,
  visitHeaders,
} from '@/feature/analytics/browser/visitClient'

/** `<PageData>` acts while the server renders the page, as `<Head>`. */
export function PageData(_data: Record<string, string | number | boolean>): null {
  return null
}

/**
 * `<Head>` acts while the server renders the page; in the browser (a
 * component shared with an island) it renders nothing and changes nothing.
 */
export function Head(_props: {
  title?: string
  lang?: string
  meta?: ({ name: string; content: string } | { property: string; content: string })[]
}): null {
  return null
}

export {
  Fragment,
  createContext,
  cloneElement,
  createRef,
  isValidElement,
  toChildArray,
  h,
  h as createElement,
} from 'preact'
export type { ComponentChildren, ComponentChild, VNode, RefObject } from 'preact'

export * from 'preact/hooks'

export {
  signal,
  computed,
  effect,
  batch,
  untracked,
  createModel,
  Signal,
  action as signalAction,
  useSignal,
  useComputed,
  useSignalEffect,
  useModel,
} from '@preact/signals'
export type { ReadonlySignal, Model, ModelConstructor } from '@preact/signals'

// MCP App widgets: defineWidget() in a `*.widget.tsx` file, and the hooks the
// widget reads its tool input/result and host context with.
export { defineWidget, isWidget } from '@/feature/mcp/app/widget'
export type { IWidgetOptions, WidgetComponent } from '@/feature/mcp/app/widget'
export {
  useHostContext,
  useLiveRefresh,
  useToolCancelled,
  useToolInput,
  useToolInputPartial,
  useToolResult,
  useWidget,
  WidgetRequestError,
} from '@/feature/mcp/app/bridge'
export type { IWidgetApi, IWidgetToolResult } from '@/feature/mcp/app/bridge'
// Send a picked or dropped file to an upload link (Uploads.create) from a widget or an island.
export { uploadFile, UploadFileError } from '@/feature/upload/uploadFile'
export type { IUploadFileOptions, IUploadFileResult } from '@/feature/upload/uploadFile'
export type {
  IMcpHostContext,
  IMcpWidgetCsp,
  IMcpWidgetPermissions,
  McpDisplayMode,
} from '@/feature/mcp/app/appProtocol'
