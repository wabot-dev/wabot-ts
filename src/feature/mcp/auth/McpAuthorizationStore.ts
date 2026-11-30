import { singleton } from '@/core/injection'
import { type IMcpAuthorizationProvider } from './IMcpAuthorization'

/**
 * Authorization providers by `@mcpServer` class: how an addon (MCP Teams)
 * protects a server without the MCP core importing it. A server has either
 * `@mcpServer({ oauth })` or a provider here, never both.
 */
@singleton()
export class McpAuthorizationStore {
  private readonly providers = new Map<Function, IMcpAuthorizationProvider>()

  set(serverConstructor: Function, provider: IMcpAuthorizationProvider): void {
    if (this.providers.has(serverConstructor)) {
      throw new Error(`${serverConstructor.name} already has an MCP authorization provider`)
    }
    this.providers.set(serverConstructor, provider)
  }

  get(serverConstructor: Function): IMcpAuthorizationProvider | undefined {
    return this.providers.get(serverConstructor)
  }
}
