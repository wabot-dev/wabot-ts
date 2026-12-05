import { uiController, view, action } from '@/feature/ui-controller'
import { McpTeam, mcpTeamPage, McpTeamErrorDto, McpTeamInvitationDto, McpTeamRequestDto } from '..'

/** The four team pages, as small as they can be: tests read the data they render. */
@uiController('/team')
export class TestTeamPages {
  constructor(private team: McpTeam) {}

  @view('join')
  @mcpTeamPage('join')
  async join(input: McpTeamInvitationDto) {
    const invitation = await this.team.invitation(input.token)
    return <pre id="data">{JSON.stringify(invitation)}</pre>
  }

  @view('login')
  @mcpTeamPage('login')
  async login(input: McpTeamRequestDto) {
    const request = await this.team.loginRequest(input.request)
    return <pre id="data">{JSON.stringify(request)}</pre>
  }

  @view('consent')
  @mcpTeamPage('consent')
  async consent(input: McpTeamRequestDto) {
    const request = await this.team.authorizationRequest(input.request)
    return <pre id="data">{JSON.stringify(request)}</pre>
  }

  @view('error')
  @mcpTeamPage('error')
  error(input: McpTeamErrorDto) {
    const error = this.team.describeError(input.error)
    return <pre id="data">{JSON.stringify(error)}</pre>
  }

  @view('connect')
  async connect() {
    return <pre id="data">{JSON.stringify(await this.team.connectOptions())}</pre>
  }

  @action()
  approve(input: McpTeamRequestDto) {
    return this.team.approve(input.request)
  }

  @action()
  deny(input: McpTeamRequestDto) {
    return this.team.deny(input.request)
  }

  @action()
  switchAccount(input: McpTeamRequestDto) {
    return this.team.switchAccount(input.request)
  }
}
