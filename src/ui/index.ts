// UI entrypoint: import from '@wabot-dev/framework/ui'.
//
// Importing this module registers Preact + @preact/signals as the default UI
// renderer. Configure your tsconfig with:
//   "jsx": "react-jsx", "jsxImportSource": "@wabot-dev/framework/ui"

import { container } from '@/core/injection'
import { UiRendererRegistry } from '@/feature/ui-controller'
import { PreactRenderer } from '@/addon/ui/preact'

container.resolve(UiRendererRegistry).setDefault(new PreactRenderer())

// Server + authoring surface: @uiController/@view/@action/@uiMiddleware,
// island(), redirect(), renderDocument(), the renderer registry and all types.
export * from '@/feature/ui-controller'

// Layout <Outlet/> for `app: true` controllers (boosted navigation).
export { Outlet } from '@/addon/ui/preact/outlet'

// <Head> declares the page's title, lang and meta tags from inside a view.
export { Head } from '@/addon/ui/preact/Head'

// <PageData> says something of the page for @analytics; the functions act on its
// visitor from an island.
export { PageData } from '@/addon/ui/preact/PageData'
export {
  rememberVisitor,
  startVisits,
  stopVisits,
  visitHeaders,
} from '@/feature/analytics/browser/visitClient'

// Plain-CSS assets registered by `import href from './x.css'`. Also published
// as `@wabot-dev/framework/ui/css-runtime`, which is what the generated CSS
// modules import; re-exported here so app code has a typed path to it.
export { getCssAsset } from '@/ui/cssRegistry'

// Preact rendering primitives.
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

// Hooks: useState, useEffect, useRef, useMemo, useCallback, useContext, ...
export * from 'preact/hooks'

// Signals: signal, computed, effect, batch, useSignal, useComputed, ...
// `action` is re-exported as `signalAction` to avoid clashing with the @action
// controller decorator from @wabot-dev/framework/ui.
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
