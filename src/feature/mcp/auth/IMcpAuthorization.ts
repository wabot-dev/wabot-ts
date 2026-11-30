import { type Express, type Request } from 'express'

import { type IConstructor } from '@/core/generics'
import { type DependencyContainer } from '@/core/injection'
import { type IMcpServerConfig } from '../metadata/IMcpServerConfig'

/** RFC 9728 protected-resource metadata. */
export interface IMcpProtectedResourceMetadata {
  resource: string
  authorization_servers: string[]
  scopes_supported?: string[]
  bearer_methods_supported: string[]
  resource_name?: string
  resource_documentation?: string
}

/**
 * How one `@mcpServer` authorizes its callers. The runtime consults it for
 * every request: `@mcpServer({ oauth })` provides one (`McpOAuth`, a resource
 * server for an external authorization server), and an addon can provide
 * another through `McpAuthorizationStore` without the MCP core importing it.
 */
export interface IMcpAuthorization {
  /** The RFC 9728 metadata document clients read to learn how to authorize. */
  readonly metadata: IMcpProtectedResourceMetadata
  /** Paths the metadata document is served at on this host. */
  readonly metadataPaths: string[]
  /**
   * Validate the request's credentials and register who is calling in the
   * per-request container. Throws `McpAuthError` (401/403) otherwise. Runs
   * before the body is read, so an unauthenticated client learns nothing.
   */
  authenticate(req: Request, container: DependencyContainer): Promise<unknown>
  /**
   * Throw unless the caller may run an operation that needs every scope in
   * `scopes` (the tool's `@mcpScopes`).
   */
  assertAllowed(container: DependencyContainer, scopes: readonly string[]): void
  /**
   * Whether `tools/list` shows a tool that needs `scopes` to this caller.
   * Omitted: every tool is listed, and a call without the scopes is refused
   * (the client can then ask for them, OAuth step-up).
   */
  canSee?(container: DependencyContainer, scopes: readonly string[]): boolean
  /**
   * Who the authenticated caller is, as `tools-list-changed` changes name
   * them. With `canSee`, it makes the server declare `tools.listChanged`: when
   * what a caller may use changes (a new role), publishing that change with
   * their subject tells their `subscriptions/listen` streams to list again.
   */
  subject?(container: DependencyContainer): string | undefined
  /** Mount extra routes, such as an authorization server, before the server's own. */
  mount?(app: Express): void
}

/** What a provider knows about the server it authorizes. */
export interface IMcpAuthorizationContext {
  serverConstructor: IConstructor<any>
  config: IMcpServerConfig
  /** `serverInfo.name`. */
  name: string
  title?: string
  /** Path of the MCP endpoint. */
  path: string
  /** Every `@mcpScopes` scope of the server's tools. */
  scopes: string[]
  baseContainer: DependencyContainer
}

/** Registered per server class in `McpAuthorizationStore`. */
export interface IMcpAuthorizationProvider {
  /** Extra `@tools` classes the server exposes along with its own. */
  tools?: IConstructor<any>[]
  create(context: IMcpAuthorizationContext): IMcpAuthorization
}
