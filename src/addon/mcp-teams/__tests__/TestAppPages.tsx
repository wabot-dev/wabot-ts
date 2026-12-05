import { action, SensitivePageGuard, uiController, view } from '@/feature/ui-controller'
import { McpTeam } from '..'

/** One of the app's own pages, not a team page: it signs people in by itself. */
@uiController({ path: '/app', middlewares: [SensitivePageGuard] })
export class TestAppPages {
  constructor(private team: McpTeam) {}

  @view('me')
  async me() {
    return <pre id="data">{JSON.stringify((await this.team.teammate()) ?? null)}</pre>
  }

  @action()
  async save() {
    return { savedBy: (await this.team.teammate())?.email ?? null }
  }
}
