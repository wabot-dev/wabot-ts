import { container } from '@/core/injection'
import { UiControllerMetadataStore } from '@/feature/ui-controller'
import { McpTeamPageGuard } from './McpTeamPageGuard'
import { type McpTeamPageKind, MCP_TEAM_PAGE_KINDS, McpTeamPageStore } from './McpTeamPageStore'

/**
 * Mark a `@view` as one of the team's pages: where the framework sends people
 * to join (`?token=`), sign in and consent (`?request=`), or see an error
 * (`?error=`). The framework protects that view and every action of its
 * controller: session cookie, same-origin check on actions,
 * `frame-ancestors 'none'`, `no-store` and no Referer. The app fails to start
 * if a page is missing or marked twice.
 */
export function mcpTeamPage(kind: McpTeamPageKind) {
  if (!MCP_TEAM_PAGE_KINDS.includes(kind)) {
    throw new Error(
      `@mcpTeamPage('${kind}'): the pages are ${MCP_TEAM_PAGE_KINDS.map((k) => `'${k}'`).join(', ')}`,
    )
  }
  return function (target: object, propertyKey: string | symbol) {
    const controllerConstructor = target.constructor as any
    container.resolve(McpTeamPageStore).save({
      kind,
      controllerConstructor,
      functionName: propertyKey.toString(),
    })
    container
      .resolve(UiControllerMetadataStore)
      .addControllerMiddleware(controllerConstructor, McpTeamPageGuard)
  }
}
