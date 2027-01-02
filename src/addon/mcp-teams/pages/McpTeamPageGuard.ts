import { type Request, type Response } from 'express'

import { injectable } from '@/core/injection'
import { type IMiddleware } from '@/feature/rest-controller'
import { isSameOriginRequest, setSensitivePageHeaders } from '@/feature/ui-controller'
import { McpTeamError } from '../errors'
import { McpTeamConfig } from '../McpTeamConfig'

/** Marks a response as served by a team page: `McpTeam` refuses to change state elsewhere. */
export const TEAM_PAGE_LOCAL = 'wabotTeamPage'

/**
 * Added by `@mcpTeamPage` to every view and action of its controller: what
 * `SensitivePageGuard` does (no caching, no framing, no Referer, state-changing
 * requests only from the same origin, checked against `MCP_TEAMS_URL`), plus
 * the mark that lets `McpTeam` approve or deny from it.
 */
@injectable()
export class McpTeamPageGuard implements IMiddleware {
  static readonly sensitivePage = true

  constructor(private readonly config: McpTeamConfig) {}

  async handle(req: Request, res: Response): Promise<void> {
    setSensitivePageHeaders(res)
    if (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      !isSameOriginRequest(req, this.config.url)
    ) {
      throw new McpTeamError('cross_site', 403, this.config.messages)
    }
    res.locals[TEAM_PAGE_LOCAL] = true
  }
}
