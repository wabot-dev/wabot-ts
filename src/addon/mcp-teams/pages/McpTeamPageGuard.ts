import { type Request, type Response } from 'express'

import { CustomError } from '@/core/error'
import { injectable } from '@/core/injection'
import { type IMiddleware } from '@/feature/rest-controller'
import { McpTeamConfig } from '../McpTeamConfig'

/** Marks a response as served by a team page: `McpTeam` refuses to change state elsewhere. */
export const TEAM_PAGE_LOCAL = 'wabotTeamPage'

/** Security headers of every team page, view or action. */
export function setTeamPageHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store')
  // No framing (clickjacking on the consent page) and no Referer leaking ?request= or ?token=.
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'")
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
}

/**
 * Whether a state-changing request comes from the team's own pages: the
 * browser says so with Fetch Metadata (`Sec-Fetch-Site`) or, failing that,
 * with `Origin`. Together with the SameSite session cookie it stops CSRF
 * without tokens in the pages.
 */
export function isSameOrigin(req: Request, origin: string): boolean {
  const site = req.get('sec-fetch-site')
  if (site) return site === 'same-origin'
  return req.get('origin') === origin
}

/**
 * Added by `@mcpTeamPage` to every view and action of its controller: no
 * caching, no framing, no Referer, and state-changing requests only from the
 * same origin.
 */
@injectable()
export class McpTeamPageGuard implements IMiddleware {
  constructor(private readonly config: McpTeamConfig) {}

  async handle(req: Request, res: Response): Promise<void> {
    setTeamPageHeaders(res)
    if (req.method !== 'GET' && req.method !== 'HEAD' && !isSameOrigin(req, this.config.url)) {
      throw new CustomError({ httpCode: 403, message: 'Cross-site request refused' })
    }
    res.locals[TEAM_PAGE_LOCAL] = true
  }
}
