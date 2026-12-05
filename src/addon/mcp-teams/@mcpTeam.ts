import { type IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import { McpAuthorizationStore } from '@/feature/mcp'
import { McpTeamAdminTools } from './admin/McpTeamAdminTools'
import { type IMcpTeamOptions } from './IMcpTeamOptions'
import { McpTeamAuthorization } from './McpTeamAuthorization'
import { TEAM_MANAGE } from './McpTeammate'

const RESERVED_ROLES = new Set(['owner', 'admin'])
const ROLE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

function validate(target: IConstructor<any>, options: IMcpTeamOptions): void {
  const where = `@mcpTeam on ${target.name}`
  if (!options || !Array.isArray(options.login) || options.login.length === 0) {
    throw new Error(`${where}: give at least one way to sign in (login: [passkey(), …])`)
  }
  const names = options.login.map((source) => source.name)
  const repeated = names.find((name, i) => names.indexOf(name) !== i)
  if (repeated) {
    throw new Error(`${where}: the login source '${repeated}' appears twice`)
  }
  const roles = Object.entries(options.roles ?? {})
  if (roles.length === 0) {
    throw new Error(`${where}: define at least one role (roles: { name: [permissions] })`)
  }
  for (const [name, permissions] of roles) {
    if (RESERVED_ROLES.has(name)) {
      throw new Error(`${where}: '${name}' is a team role, not a server role; choose another name`)
    }
    if (!ROLE_NAME.test(name)) {
      throw new Error(`${where}: invalid role name '${name}' (letters, digits, _ and -)`)
    }
    if (!Array.isArray(permissions) || permissions.some((p) => typeof p !== 'string' || !p)) {
      throw new Error(`${where}: the role '${name}' needs a list of permission names`)
    }
  }
  for (const [permission, allows] of Object.entries(options.permissions ?? {})) {
    if (permission === TEAM_MANAGE) {
      throw new Error(
        `${where}: '${TEAM_MANAGE}' is the team's own permission; choose another name`,
      )
    }
    if (typeof allows !== 'string' || !allows.trim()) {
      throw new Error(
        `${where}: say what the permission '${permission}' allows (permissions: { '${permission}': 'Sees …' })`,
      )
    }
  }
}

/**
 * Protect an `@mcpServer` with the app's team: only members with a role on
 * this server connect, each sees only the tools their role allows, and the
 * agent they use does not matter. This server says how people sign in and
 * which roles exist here; the team (members, invitations, owner, admins) is
 * one per app and shared by every server with `@mcpTeam`.
 *
 * ```ts
 * @mcpServer({ name: 'pedidos', tools: [OrdersTools] })
 * @mcpTeam({
 *   login: [passkey()],
 *   roles: { lector: ['read'], editor: ['read', 'write'] },
 * })
 * export class OrdersMcpServer {}
 * ```
 */
export function mcpTeam(options: IMcpTeamOptions) {
  return function (target: IConstructor<any>) {
    validate(target, options)
    container.resolve(McpAuthorizationStore).set(target, {
      tools: [McpTeamAdminTools],
      create: (context) => new McpTeamAuthorization(context, options),
    })
  }
}
