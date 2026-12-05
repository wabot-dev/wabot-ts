import { singleton } from '@/core/injection'

/** What the team knows about one of its servers. */
export interface IMcpTeamServer {
  /** `@mcpServer` name: roles are stored under it. */
  name: string
  title?: string
  /** Path of the MCP endpoint. */
  path: string
  /** Resource URI: the team's origin plus the path. Tokens are issued for it. */
  resource: string
  /** Login sources accepted on this server. */
  sources: string[]
  roles: ReadonlyMap<string, readonly string[]>
  /** `@mcpTeam({ permissions })`: permission → what it allows. */
  permissions: ReadonlyMap<string, string>
  /** Every `@mcpScopes` scope of its tools. */
  scopes: string[]
}

function normalizeResource(resource: string): string {
  return resource.endsWith('/') ? resource.slice(0, -1) : resource
}

/** The servers that use `@mcpTeam`: one team per app, shared by all of them. */
@singleton()
export class McpTeamRegistry {
  private readonly servers = new Map<string, IMcpTeamServer>()

  register(server: IMcpTeamServer): void {
    const existing = this.servers.get(server.name)
    if (existing && existing.path !== server.path) {
      throw new Error(
        `Two @mcpTeam servers are named '${server.name}' (${existing.path} and ${server.path}). ` +
          'Roles are stored by server name: give each server its own name.',
      )
    }
    this.servers.set(server.name, server)
  }

  get(name: string): IMcpTeamServer | undefined {
    return this.servers.get(name)
  }

  byResource(resource: string): IMcpTeamServer | undefined {
    const wanted = normalizeResource(resource)
    for (const server of this.servers.values()) {
      if (normalizeResource(server.resource) === wanted) return server
    }
    return undefined
  }

  all(): IMcpTeamServer[] {
    return [...this.servers.values()]
  }
}
