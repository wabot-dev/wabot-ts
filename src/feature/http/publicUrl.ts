import { Env } from '@/core/env'
import { container } from '@/core/injection'

/**
 * The app's public origin, for links it hands out (an upload link, a page
 * to open): `WABOT_PUBLIC_URL`, else `MCP_TEAMS_URL`, else
 * `http://localhost:<PORT>`. Behind a tunnel or a load balancer set
 * `WABOT_PUBLIC_URL` (`https://app.example.com`): the address people reach.
 */
export function publicUrl(env: Env = container.resolve(Env)): string {
  const configured =
    env.requireString('WABOT_PUBLIC_URL', { default: '' }) ||
    env.requireString('MCP_TEAMS_URL', { default: '' })
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      throw new Error(
        `WABOT_PUBLIC_URL must be a URL like https://app.example.com (got '${configured}')`,
      )
    }
  }
  return `http://localhost:${env.requireString('PORT', { default: '3000' })}`
}
