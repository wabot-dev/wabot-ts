/**
 * Constants and types of the MCP Apps extension (`io.modelcontextprotocol/ui`,
 * spec 2026-01-26): interactive HTML views a host renders in a sandboxed
 * iframe next to a tool result. Shared by the server side and the in-iframe
 * runtime, so nothing here may import Node or DOM APIs.
 *
 * @see https://github.com/modelcontextprotocol/ext-apps
 */

/** Extension id, in client capabilities `extensions`. */
export const MCP_UI_EXTENSION = 'io.modelcontextprotocol/ui'

/** MIME type of an MCP App view (the only one in the spec's MVP). */
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'

/** Revision of the View↔Host protocol the widget runtime speaks. */
export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26'

/**
 * Origins a view may reach. The host builds the iframe's Content Security
 * Policy from them and blocks everything else: by default a view can load
 * nothing from the network (`connect-src 'none'`), which is why widgets ship
 * as one self-contained HTML document.
 */
export interface IMcpWidgetCsp {
  /** `fetch`, XHR and WebSocket targets (`connect-src`). */
  connectDomains?: string[]
  /** Images, scripts, stylesheets, fonts and media (wildcards like `https://*.example.com` allowed). */
  resourceDomains?: string[]
  /** Nested iframes (`frame-src`). */
  frameDomains?: string[]
  /** Allowed `<base href>` targets (`base-uri`). */
  baseUriDomains?: string[]
}

/** Browser permissions a view asks for. Hints: hosts may refuse; feature-detect. */
export interface IMcpWidgetPermissions {
  camera?: boolean
  microphone?: boolean
  geolocation?: boolean
  clipboardWrite?: boolean
}

/** `_meta.ui` of a UI resource, as sent on the wire. */
export interface IMcpUiResourceMeta {
  csp?: IMcpWidgetCsp
  permissions?: {
    camera?: object
    microphone?: object
    geolocation?: object
    clipboardWrite?: object
  }
  domain?: string
  prefersBorder?: boolean
}

/** Who may call a tool: the model, the view (`app`), or both (the default). */
export type McpToolVisibility = 'model' | 'app'

/** `_meta.ui` of a tool, as sent on the wire. */
export interface IMcpUiToolMeta {
  resourceUri: string
  visibility?: McpToolVisibility[]
}

/**
 * Live views (a wabot extension, not part of MCP Apps): the view calls its
 * tool again every few seconds and re-renders when the result changed. The
 * timing goes in the tool's `_meta` and, with the tool name and arguments, in
 * the `_meta` of each result of that tool.
 */
export const MCP_LIVE_META_KEY = 'dev.wabot/live'

/** How often a live view asks again. */
export interface IMcpLiveOptions {
  /** Interval while things are changing, in ms (at least 1000). Default 2000. */
  everyMs?: number
  /** Interval once nothing changed for `slowAfterMs`, in ms (at least 1000). Default 10000. */
  slowEveryMs?: number
  /** Time without changes before slowing down, in ms. Default 5 minutes. */
  slowAfterMs?: number
  /** Failed calls in a row before the view stops asking. Default 5. */
  maxFailures?: number
}

export type IMcpLiveTiming = Required<IMcpLiveOptions>

/** What a live view needs to call its tool again. */
export interface IMcpLiveConfig extends IMcpLiveTiming {
  tool: string
  arguments?: Record<string, unknown>
}

export const MCP_LIVE_DEFAULTS: IMcpLiveTiming = {
  everyMs: 2_000,
  slowEveryMs: 10_000,
  slowAfterMs: 5 * 60_000,
  maxFailures: 5,
}

export type McpDisplayMode = 'inline' | 'fullscreen' | 'pip'

/** What the host tells a view about where and how it is shown. Every field is optional. */
export interface IMcpHostContext {
  /** The tool call this view belongs to. */
  toolInfo?: { id?: string | number; tool: { name: string; [key: string]: unknown } }
  theme?: 'light' | 'dark'
  /** Host design tokens: CSS custom properties (applied to `:root` by the runtime) and font CSS. */
  styles?: { variables?: Record<string, string>; css?: { fonts?: string } }
  displayMode?: McpDisplayMode
  availableDisplayModes?: McpDisplayMode[]
  containerDimensions?: {
    width?: number
    maxWidth?: number
    height?: number
    maxHeight?: number
  }
  /** BCP 47, e.g. `es-CO`. */
  locale?: string
  /** IANA, e.g. `America/Bogota`. */
  timeZone?: string
  userAgent?: string
  platform?: 'web' | 'desktop' | 'mobile'
  deviceCapabilities?: { touch?: boolean; hover?: boolean }
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number }
  [key: string]: unknown
}

/** Does a request's client capabilities say it renders MCP App views? */
export function clientSupportsMcpApps(clientCapabilities: unknown): boolean {
  const extensions = (clientCapabilities as { extensions?: Record<string, unknown> } | undefined)
    ?.extensions
  const ui = extensions?.[MCP_UI_EXTENSION] as { mimeTypes?: unknown } | undefined
  return Array.isArray(ui?.mimeTypes) && ui.mimeTypes.includes(MCP_APP_MIME_TYPE)
}
