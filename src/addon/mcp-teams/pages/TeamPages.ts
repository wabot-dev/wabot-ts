import { singleton } from '@/core/injection'
import { UiControllerMetadataStore } from '@/feature/ui-controller'
import { McpTeamConfig } from '../McpTeamConfig'
import { type McpTeamPageKind, McpTeamPageStore } from './McpTeamPageStore'

/** Absolute URLs of the app's team pages. */
@singleton()
export class TeamPages {
  private routes?: Record<McpTeamPageKind, string>

  constructor(
    private readonly config: McpTeamConfig,
    private readonly store: McpTeamPageStore,
    private readonly ui: UiControllerMetadataStore,
  ) {}

  /** Throws, naming what is wrong, unless the four pages exist exactly once. */
  check(): void {
    this.routes = this.store.routes(this.ui)
  }

  url(kind: McpTeamPageKind, params: Record<string, string> = {}): string {
    this.routes ??= this.store.routes(this.ui)
    const url = new URL(this.routes[kind], this.config.url)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    return url.toString()
  }
}
