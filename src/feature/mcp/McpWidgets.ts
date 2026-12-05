import { createHash } from 'node:crypto'
import { type IConstructor } from '@/core/generics'
import { type DependencyContainer } from '@/core/injection'
import { ToolMetadataStore } from '@/feature/tool'
import { publicUrl } from '@/feature/http/publicUrl'
import {
  type IMcpLiveTiming,
  type IMcpWidgetCsp,
  type IMcpUiResourceMeta,
  type IMcpUiToolMeta,
  MCP_APP_MIME_TYPE,
} from './app/appProtocol'
import { type IWidgetMeta, WIDGET_MARKER, widgetName, type WidgetComponent } from './app/widget'
import { McpServerMetadataStore } from './metadata'
import { type IMcpResource, type IMcpResourceContents } from './protocol'
import { Logger } from '@/core/logger'

const logger = new Logger('wabot:mcp')

/** A dev build is reused this long, so a list and the read right after bundle once. */
const DEV_BUILD_REUSE_MS = 2_000

/** `ui://server/Name?v=…` → `ui://server/Name`: every version of a widget reads the current one. */
function baseUri(uri: string): string {
  const query = uri.indexOf('?')
  return query === -1 ? uri : uri.slice(0, query)
}

function contentVersion(html: string): string {
  return createHash('sha256').update(html).digest('hex').slice(0, 12)
}

interface IWidgetEntry {
  widget: WidgetComponent
  name: string
  resource: IMcpResource
  meta: IMcpUiResourceMeta
  /** Last dev build, reused for DEV_BUILD_REUSE_MS. */
  devBuild?: { html: Promise<string>; at: number }
  /** Logged once: a widget that fails to bundle is listed without a version. */
  warned?: boolean
}

export interface IMcpWidgetRead {
  contents: IMcpResourceContents[]
  /** Whether the HTML was built for this read (dev) rather than prebuilt. */
  builtOnDemand: boolean
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}

function withConnectDomain(csp: IMcpWidgetCsp | undefined, origin: string): IMcpWidgetCsp {
  const domains = csp?.connectDomains ?? []
  return { ...csp, connectDomains: domains.includes(origin) ? domains : [...domains, origin] }
}

function resourceMeta(meta: IWidgetMeta): IMcpUiResourceMeta {
  const { permissions, domain, prefersBorder, uploads } = meta.options
  const csp = uploads ? withConnectDomain(meta.options.csp, publicUrl()) : meta.options.csp
  const grants = permissions
    ? Object.fromEntries(
        Object.entries(permissions)
          .filter(([, granted]) => granted)
          .map(([name]) => [name, {}]),
      )
    : {}
  return withoutUndefined({
    csp: csp && Object.keys(csp).length > 0 ? csp : undefined,
    permissions: Object.keys(grants).length > 0 ? grants : undefined,
    domain,
    prefersBorder,
  })
}

/**
 * Tips for the agent building the server, from how its tools open views.
 * Hosts add a new copy of the view for every call of a tool that opens it, and
 * the model never sees the view, so it tends to "show" again after creating or
 * editing: one model-visible tool per view keeps the chat to one copy.
 */
export function viewTips(openers: Map<string, string[]>, live: Set<string>): string[] {
  const tips: string[] = []
  for (const [name, tools] of openers) {
    if (tools.length < 2) continue
    const liveTool = tools.find((tool) => live.has(tool))
    tips.push(
      `Widget '${name}' opens from ${tools.length} tools the model can call (${tools.join(', ')}): ` +
        'every call adds another copy of the view to the chat, and the model, which never sees ' +
        'the view, tends to call a "show" tool again right after creating or editing. Tip: ' +
        (liveTool
          ? `keep it only on ${liveTool} (live), `
          : `link it to one read-only tool with @mcpWidget(${name}, { live: true }), so the copy ` +
            'the person keeps open follows every later change, ') +
        'and in the descriptions of the tools that create or edit, ask the model to call that ' +
        'tool once, or say that the open view refreshes by itself (skill wabot-mcp, "One view ' +
        'per thing").',
    )
  }
  return tips
}

/**
 * The widgets (MCP App views) the tools of one `@mcpServer` link to with
 * `@mcpWidget`: the `_meta.ui` of each tool and the `ui://` resource that
 * serves each widget's HTML.
 */
export class McpWidgets {
  /** `_meta.ui` per tool function name. */
  readonly toolMeta = new Map<string, IMcpUiToolMeta>()
  /** Timing per tool function linked with `{ live }`. */
  readonly live = new Map<string, IMcpLiveTiming>()
  /** Advice for the agent building the server; the runtime logs it at startup. */
  readonly tips: string[]
  private readonly byUri = new Map<string, IWidgetEntry>()

  constructor(
    serverName: string,
    toolClasses: IConstructor<any>[],
    baseContainer: DependencyContainer,
    private readonly alias?: Record<string, string>,
  ) {
    const store = baseContainer.resolve(McpServerMetadataStore)
    const toolStore = baseContainer.resolve(ToolMetadataStore)
    const byName = new Map<string, WidgetComponent>()
    const openers = new Map<string, string[]>()
    for (const toolClass of toolClasses) {
      for (const [functionName, link] of store.getToolWidgets(toolClass)) {
        const name = widgetName(link.widget)
        if (!name) {
          throw new Error(
            `${toolClass.name}.${functionName}: its widget has no name — make it the default export of a *.widget.tsx file`,
          )
        }
        const known = byName.get(name)
        if (known && known !== link.widget) {
          throw new Error(`Two different widgets are named '${name}'`)
        }
        byName.set(name, link.widget)

        if (link.live) {
          if (!toolStore.getToolOptions(toolClass, functionName)?.readOnly) {
            throw new Error(
              `${toolClass.name}.${functionName}: a live widget calls its tool again every few seconds, so the tool must only read — add @toolOptions({ readOnly: true }), or drop live`,
            )
          }
          this.live.set(functionName, link.live)
        }
        if (!link.visibility || link.visibility.includes('model')) {
          openers.set(name, [...(openers.get(name) ?? []), functionName])
        }

        const uri = `ui://${encodeURIComponent(serverName)}/${encodeURIComponent(name)}`
        this.toolMeta.set(
          functionName,
          withoutUndefined({ resourceUri: uri, visibility: link.visibility }),
        )
        if (!this.byUri.has(uri)) {
          const meta = link.widget[WIDGET_MARKER]
          const uiMeta = resourceMeta(meta)
          this.byUri.set(uri, {
            widget: link.widget,
            name,
            meta: uiMeta,
            resource: withoutUndefined({
              uri,
              name,
              title: meta.options.title,
              description: meta.options.description,
              mimeType: MCP_APP_MIME_TYPE,
              _meta: Object.keys(uiMeta).length > 0 ? { ui: uiMeta } : undefined,
            }),
          })
        }
      }
    }
    this.tips = viewTips(openers, new Set(this.live.keys()))
  }

  get size(): number {
    return this.byUri.size
  }

  /** The `ui://` resources, unversioned (see `versionedUris`). */
  get resources(): IMcpResource[] {
    return [...this.byUri.values()].map((entry) => entry.resource)
  }

  /**
   * Each widget's URI with a hash of its HTML (`ui://shop/OrderCard?v=3f9a…`),
   * by plain URI. Hosts keep a view's HTML by its URI — claude.ai keeps it
   * across restarts and reconnections — so a changed widget gets a new URI and
   * is fetched again once the host refreshes the tool list. Any version (or
   * none) reads the current HTML, so a host holding an old list still gets a
   * view. A widget that cannot be bundled is listed without a version.
   */
  async versionedUris(): Promise<Map<string, string>> {
    const uris = new Map<string, string>()
    await Promise.all(
      [...this.byUri.entries()].map(async ([uri, entry]) => {
        const html = await this.html(entry).catch((err) => {
          if (!entry.warned) logger.warn(`Widget '${entry.name}' could not be bundled`, err)
          entry.warned = true
          return undefined
        })
        uris.set(uri, html === undefined ? uri : `${uri}?v=${contentVersion(html.html)}`)
      }),
    )
    return uris
  }

  /** The resources with versioned URIs, for `resources/list`. */
  async versionedResources(): Promise<IMcpResource[]> {
    const uris = await this.versionedUris()
    return this.resources.map((resource) => ({
      ...resource,
      uri: uris.get(resource.uri) ?? resource.uri,
    }))
  }

  has(uri: string): boolean {
    return this.byUri.has(baseUri(uri))
  }

  /** Prebuilt HTML, or a fresh dev build (reused for a moment); undefined if it has neither. */
  private async html(
    entry: IWidgetEntry,
  ): Promise<{ html: string; builtOnDemand: boolean } | undefined> {
    const meta = entry.widget[WIDGET_MARKER]
    if (meta.html !== undefined) return { html: meta.html, builtOnDemand: false }
    if (!meta.importPath) return undefined
    const now = Date.now()
    if (!entry.devBuild || now - entry.devBuild.at > DEV_BUILD_REUSE_MS) {
      const importPath = meta.importPath
      // esbuild is app tooling: only loaded when a widget is bundled on demand.
      const html = import('./app/WidgetBundler').then(({ buildWidgetHtml }) =>
        buildWidgetHtml({
          importPath,
          name: entry.name,
          title: meta.options.title,
          alias: this.alias,
        }),
      )
      entry.devBuild = { html, at: now }
      html.catch(() => (entry.devBuild = undefined))
    }
    return { html: await entry.devBuild.html, builtOnDemand: true }
  }

  /**
   * The widget's HTML document: embedded by the production build, or bundled
   * now from its source when the runner discovered it (dev, tests).
   */
  async read(uri: string): Promise<IMcpWidgetRead> {
    const entry = this.byUri.get(baseUri(uri))!
    const built = await this.html(entry)
    if (!built) {
      throw new Error(
        `Widget '${entry.name}' has no HTML: name its file ${entry.name}.widget.tsx inside the project so the runner discovers it (tests: createMcpHarness({ widgetFiles }))`,
      )
    }
    const { html, builtOnDemand } = built
    return {
      builtOnDemand,
      contents: [
        withoutUndefined({
          uri,
          mimeType: MCP_APP_MIME_TYPE,
          text: html,
          _meta: Object.keys(entry.meta).length > 0 ? { ui: entry.meta } : undefined,
        }),
      ],
    }
  }
}
