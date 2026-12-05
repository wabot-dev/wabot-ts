import path from 'node:path'

import { type IConstructor } from '@/core/generics'
import { singleton } from '@/core/injection'
import { type UiControllerMetadataStore } from '@/feature/ui-controller'

/** The pages the team needs from the app. */
export type McpTeamPageKind = 'join' | 'login' | 'consent' | 'error'

export const MCP_TEAM_PAGE_KINDS: readonly McpTeamPageKind[] = ['join', 'login', 'consent', 'error']

interface IPageMetadata {
  kind: McpTeamPageKind
  controllerConstructor: IConstructor<any>
  functionName: string
}

/** Which `@view` is each team page (`@mcpTeamPage`). */
@singleton()
export class McpTeamPageStore {
  private readonly pages: IPageMetadata[] = []

  save(page: IPageMetadata): void {
    this.pages.push(page)
  }

  /**
   * The route of each page. Throws, naming the problem, if one is missing,
   * repeated, or not a `@view` of a `@uiController`.
   */
  routes(ui: UiControllerMetadataStore): Record<McpTeamPageKind, string> {
    const routes: Partial<Record<McpTeamPageKind, string>> = {}
    const problems: string[] = []
    for (const kind of MCP_TEAM_PAGE_KINDS) {
      const pages = this.pages.filter((page) => page.kind === kind)
      if (pages.length === 0) {
        problems.push(`no @view is marked @mcpTeamPage('${kind}')`)
        continue
      }
      if (pages.length > 1) {
        const where = pages.map((p) => `${p.controllerConstructor.name}.${p.functionName}`)
        problems.push(`@mcpTeamPage('${kind}') is on ${where.join(' and ')}: keep one`)
        continue
      }
      const page = pages[0]!
      const view = ui
        .getControllerViewsInfo(page.controllerConstructor)
        .find((v) => v.functionName === page.functionName)
      if (!view) {
        problems.push(
          `${page.controllerConstructor.name}.${page.functionName} has @mcpTeamPage('${kind}') but no @view`,
        )
        continue
      }
      const route = path.posix.join('/', view.controller.path, view.config?.path ?? '')
      if (route.includes('/:')) {
        problems.push(`@mcpTeamPage('${kind}') cannot have route parameters (${route})`)
        continue
      }
      routes[kind] = route
    }
    if (problems.length > 0) {
      throw new Error(
        `MCP Teams needs four pages of the app (join, login, consent, error): ${problems.join('; ')}. ` +
          'The wabot-mcp-teams skill has them ready to copy.',
      )
    }
    return routes as Record<McpTeamPageKind, string>
  }
}
