import { type IMcpOAuthConfig } from '../auth/McpOAuthConfig'
import { type IConstructor } from '@/core/generics'
import { type IToolRef } from '@/feature/tool'

export interface IMcpServerCacheConfig {
  /**
   * How long clients may cache `server/discover` and `tools/list`, in
   * milliseconds. Defaults to 5 minutes: the tool set only changes on deploy.
   */
  ttlMs?: number
  /**
   * `public` lets shared caches reuse the answer across users; `private`
   * scopes it to one authorization context. Defaults to `private` when the
   * server has a guard or any other middleware, `public` otherwise.
   */
  scope?: 'public' | 'private'
}

export interface IMcpServerConfig {
  /** Path of the MCP endpoint. Defaults to `/mcp`. */
  path?: string
  /** `serverInfo.name`. Defaults to the class name. */
  name?: string
  /** `serverInfo.version`. Defaults to `1.0.0`. */
  version?: string
  /** Human-readable name shown by clients. */
  title?: string
  /** What the server does, shown by clients. */
  description?: string
  websiteUrl?: string
  /**
   * Guidance for the model on how to use this server as a whole, returned by
   * `server/discover`. Don't repeat what the tool descriptions already say.
   */
  instructions?: string
  /**
   * Protect the endpoint as an OAuth 2.1 resource server (MCP authorization):
   * publish the protected-resource metadata and require bearer tokens from
   * the configured authorization servers. `true` takes every setting from the
   * environment (`MCP_OAUTH_*`); an object overrides them.
   */
  oauth?: true | Partial<IMcpOAuthConfig>
  /** `@tools` classes whose `@description` methods become MCP tools. */
  tools?: IConstructor<any>[]
  /** If set, only these tools (class or function name) are exposed. */
  allow?: IToolRef[]
  /** These tools (class or function name) are never exposed. */
  deny?: IToolRef[]
  /**
   * Origins allowed to call the endpoint from a browser (exact match, e.g.
   * `https://app.example.com`). A request carrying any other `Origin` header
   * gets 403 — the DNS-rebinding protection the spec requires. Requests
   * without `Origin` (servers, CLIs, desktop clients) are not affected.
   * Use `['*']` to accept any origin.
   */
  allowedOrigins?: string[]
  cache?: IMcpServerCacheConfig
  /** Largest accepted request body (an Express `limit`). Defaults to `4mb`. */
  bodyLimit?: string | number
}
