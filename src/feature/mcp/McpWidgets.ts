import { type IConstructor } from '@/core/generics'
import { type DependencyContainer } from '@/core/injection'
import { type IMcpUiResourceMeta, type IMcpUiToolMeta, MCP_APP_MIME_TYPE } from './app/appProtocol'
import { type IWidgetMeta, WIDGET_MARKER, widgetName, type WidgetComponent } from './app/widget'
import { McpServerMetadataStore } from './metadata'
import { type IMcpResource, type IMcpResourceContents } from './protocol'

interface IWidgetEntry {
  widget: WidgetComponent
  name: string
  resource: IMcpResource
  meta: IMcpUiResourceMeta
}

export interface IMcpWidgetRead {
  contents: IMcpResourceContents[]
  /** Whether the HTML was built for this read (dev) rather than prebuilt. */
  builtOnDemand: boolean
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}

function resourceMeta(meta: IWidgetMeta): IMcpUiResourceMeta {
  const { csp, permissions, domain, prefersBorder } = meta.options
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
 * The widgets (MCP App views) the tools of one `@mcpServer` link to with
 * `@mcpWidget`: the `_meta.ui` of each tool and the `ui://` resource that
 * serves each widget's HTML.
 */
export class McpWidgets {
  /** `_meta.ui` per tool function name. */
  readonly toolMeta = new Map<string, IMcpUiToolMeta>()
  private readonly byUri = new Map<string, IWidgetEntry>()

  constructor(
    serverName: string,
    toolClasses: IConstructor<any>[],
    baseContainer: DependencyContainer,
    private readonly alias?: Record<string, string>,
  ) {
    const store = baseContainer.resolve(McpServerMetadataStore)
    const byName = new Map<string, WidgetComponent>()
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
  }

  get size(): number {
    return this.byUri.size
  }

  get resources(): IMcpResource[] {
    return [...this.byUri.values()].map((entry) => entry.resource)
  }

  has(uri: string): boolean {
    return this.byUri.has(uri)
  }

  /**
   * The widget's HTML document: embedded by the production build, or bundled
   * now from its source when the runner discovered it (dev, tests).
   */
  async read(uri: string): Promise<IMcpWidgetRead> {
    const entry = this.byUri.get(uri)!
    const meta = entry.widget[WIDGET_MARKER]
    let html = meta.html
    const builtOnDemand = html === undefined
    if (html === undefined) {
      if (!meta.importPath) {
        throw new Error(
          `Widget '${entry.name}' has no HTML: name its file ${entry.name}.widget.tsx inside the project so the runner discovers it (tests: createMcpHarness({ widgetFiles }))`,
        )
      }
      // esbuild is app tooling: only loaded when a widget is bundled on demand.
      const { buildWidgetHtml } = await import('./app/WidgetBundler')
      html = await buildWidgetHtml({
        importPath: meta.importPath,
        name: entry.name,
        title: meta.options.title,
        alias: this.alias,
      })
    }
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
