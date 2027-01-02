import { type Request, type Response } from 'express'

import { CustomError } from '@/core/error'
import { injectable } from '@/core/injection'
import { type IMiddleware } from '@/feature/rest-controller'

/**
 * Headers of a page that shows or takes something sensitive: never cached,
 * never framed (clickjacking), no Referer leaking the URL's query (a token, a
 * request id), no MIME sniffing, no `<base>` to retarget relative links.
 *
 * No `form-action`: a page whose form ends in a redirect to another site (the
 * MCP Teams consent page goes back to the agent) would be blocked by it.
 */
export function setSensitivePageHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store')
  // Appended: next to a page's own `csp`, the browser enforces both.
  res.append('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'")
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
}

/**
 * Whether a request comes from a page of this same site: the browser says so
 * with Fetch Metadata (`Sec-Fetch-Site`) or, in browsers without it, with
 * `Origin`, compared with `origin` (the app's public URL) or else with the
 * request's own host. With a `SameSite` session cookie it stops CSRF without
 * tokens in the pages. A request with neither header is not from a browser
 * page, so it is not same-origin.
 */
export function isSameOriginRequest(req: Request, origin?: string): boolean {
  const site = req.get('sec-fetch-site')
  if (site) return site === 'same-origin'
  const from = req.get('origin')
  if (!from) return false
  if (origin) return from === origin
  try {
    return new URL(from).host === req.get('host')
  } catch {
    return false
  }
}

/**
 * For a `@uiController` whose pages show or take something sensitive (a
 * password, a payment, a signed-in person's data): the headers of
 * {@link setSensitivePageHeaders} on every view and action, and actions only
 * from the same site. The pages need no CSRF tokens.
 *
 * ```ts
 * @uiController({ path: '/settings', middlewares: [SensitivePageGuard] })
 * ```
 */
@injectable()
export class SensitivePageGuard implements IMiddleware {
  /** Its pages are not measured by `@analytics`, unless they ask for it. */
  static readonly sensitivePage = true

  async handle(req: Request, res: Response): Promise<void> {
    setSensitivePageHeaders(res)
    if (req.method !== 'GET' && req.method !== 'HEAD' && !isSameOriginRequest(req)) {
      throw new CustomError({ httpCode: 403, code: 'CROSS_SITE', message: 'Cross-site request' })
    }
  }
}
