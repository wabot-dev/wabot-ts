---
name: wabot-mcp
description: Use when exposing a Wabot app's tools to MCP clients (Claude, ChatGPT, Cursor, IDEs, other agents) as a Model Context Protocol server. Covers @mcpServer (Streamable HTTP, MCP revision 2026-07-28, stateless), reusing @tools classes as MCP tools, guards and @rateLimit on the server class, allowedOrigins, cache hints, McpRequestContext, how tool results and errors map to tools/call, and createMcpHarness for tests. Tools themselves are written as in wabot-mindset; auth guards come from wabot-auth.
---

# MCP servers

`@mcpServer` publishes `@tools` classes over the **Model Context Protocol**, so any MCP client — Claude, ChatGPT, Cursor, an IDE, another agent — can discover and call them. The same tool class can serve a mindset, an agent and an MCP server at once.

Everything ships from the root entry (`@wabot-dev/framework`); no extra package to install.

The server speaks **MCP revision 2026-07-28** over **Streamable HTTP**: stateless (no `initialize` handshake, no sessions), one `POST` endpoint, every request carries its protocol version and client capabilities. It scales behind a plain load balancer — no sticky sessions. Clients that only speak 2025-11-25 or earlier get an `UnsupportedProtocolVersion` error (`-32022`) listing `2026-07-28`; current SDKs and clients negotiate it.

## Declaring a server

```typescript
import {
  description,
  isNumber,
  isString,
  jwtGuard,
  mcpServer,
  rateLimit,
  tools,
} from '@wabot-dev/framework'

class FindOrderArgs {
  @isString()
  @description('Order id, e.g. A-1041')
  id!: string
}

@tools()
export class OrdersTools {
  constructor(
    private orders: OrderService,
    private auth: Auth<SessionInfo>,
  ) {}

  @description('Look up an order by id and return its status and total')
  async findOrder(args: FindOrderArgs) {
    return this.orders.find(this.auth.require().userId, args.id) // objects are sent as JSON text
  }
}

@mcpServer({
  path: '/mcp', // default
  name: 'shop', // serverInfo.name — default: the class name
  version: '1.4.0', // serverInfo.version — default: 1.0.0
  instructions: 'Use findOrder before answering questions about an order.',
  tools: [OrdersTools],
})
@jwtGuard()
@rateLimit({ limit: 120, windowSeconds: 60 })
export class ShopMcpServer {}
```

The runner discovers `@mcpServer` classes like controllers and mounts each on the shared HTTP server (`PORT`), next to REST and UI routes. Manually: `runMcpServers([ShopMcpServer])`, or `registerMcpServers(...)` to mount without opening the port.

The class body is empty for now. Every `@description` method of the listed `@tools` classes becomes an MCP tool: the method name is the tool name, `@description` its description, and the args class (validators + `@description` per property) its `inputSchema`, in declaration order. Write tools exactly as for a mindset (see `wabot-mindset` and `wabot-validation`).

`IMcpServerConfig`:

| Field                                                   | Purpose                                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `path`                                                  | Endpoint path. Default `/mcp`. Two servers cannot share one                                |
| `name`, `version`, `title`, `description`, `websiteUrl` | `serverInfo` shown by clients                                                              |
| `instructions`                                          | Guidance for the model about the server as a whole (don't repeat tool descriptions)        |
| `tools`                                                 | `@tools` classes to expose                                                                 |
| `allow` / `deny`                                        | Expose only / never these tools (class or method name), as for agents                      |
| `allowedOrigins`                                        | Browser origins allowed to call the endpoint (exact match, `['*']` for any). Default: none |
| `cache: { ttlMs?, scope? }`                             | Cache hints on `server/discover` and `tools/list`. Default 5 min; `private` when guarded   |
| `bodyLimit`                                             | Largest request body. Default `4mb`                                                        |

## Auth, rate limits and other middlewares

Put guards and middlewares **on the server class**: they run, top to bottom, for every request to the endpoint — before any MCP processing, so an unauthenticated client gets `401` first.

- `@jwtGuard()` — `Authorization: Bearer <jwt>`. A refused request gets `401` with `WWW-Authenticate: Bearer`.
- `@apiKeyGuard()` — `Authorization: Api-Key <secret>`. Works with clients that let you set headers (Claude Code, Cursor, most SDKs).
- `@rateLimit(...)` — the spec requires rate-limiting tool calls; the default key is per-endpoint-per-IP, pass `key` to limit per user or key.
- Any `@middleware(X)`.

Tools read the caller from `Auth<D>` as usual (`auth.require()`). OAuth 2.1 discovery (protected-resource metadata) is not built in yet: for clients that only do OAuth, put the server behind your own authorization server and validate its tokens in a custom middleware.

Requests carrying an `Origin` header that is not in `allowedOrigins` are refused with `403` (DNS-rebinding protection). Servers, CLIs and desktop clients send no `Origin` and are not affected. Allowed origins also get CORS headers and preflight answers.

## What clients get

- **`server/discover`** — supported versions, capabilities (`tools`), `serverInfo`, `instructions`.
- **`tools/list`** — every exposed tool, in declaration order.
- **`tools/call`** — the tool's return value as one text block: strings as is, numbers/booleans stringified, objects as JSON, `undefined` as `success`. The client sees the same text a mindset's model would.
  - Invalid arguments (failed validators) and exceptions thrown by the tool come back as a **tool error** (`isError: true`) with the description, so the model can correct itself. Never thrown back as a protocol error.
  - An unknown or denied tool name is a protocol error (`-32602`).

Protocol errors are JSON-RPC errors with the HTTP status the spec requires (`400` for bad `_meta`/headers/version, `404` for unknown methods, `405` for `GET`/`DELETE`). A guard or rate limit that refuses a request answers its own status (`401`, `403`, `429`) with JSON-RPC code `-32000` and `data.httpStatus`.

## `McpRequestContext`

Inject `McpRequestContext` into a tool (or a service it uses) to read the current request: `requestId`, `method`, `protocolVersion`, `clientCapabilities`, `clientInfo`. It only exists in the per-request container of an MCP call. `clientInfo` is self-reported — use it for logs, never for authorization. Nothing persists between requests: the protocol is stateless, so state that spans calls must travel as tool arguments (e.g. an id your tool returned earlier).

## Testing — `createMcpHarness`

From `@wabot-dev/framework/testing`. Mounts `@mcpServer` classes on a private ephemeral-port server and speaks the protocol for you (required `_meta`, `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` headers):

```typescript
import { createMcpHarness, McpHarness } from '@wabot-dev/framework/testing'

let mcp: McpHarness
before(async () => {
  mcp = await createMcpHarness({
    servers: [ShopMcpServer],
    jwt: true, // test JwtConfig so @jwtGuard works
    register: [[OrderService, fakeOrders]],
  })
})
after(() => mcp.close())

test('finds an order', async () => {
  const client = mcp.as({ userId: 'u1' }) // signed Bearer token; withHeaders({...}) for API keys
  const tools = await client.listTools()
  const result = await client.callTool('findOrder', { id: 'A-1041' })
  assert.equal(result.isError, undefined)
  assert.deepEqual(JSON.parse(result.content[0].text), { id: 'A-1041', status: 'paid' })
})
```

- `discover()`, `listTools()`, `callTool(name, args)` return the result and throw `McpHarnessError` (with `.error.code`) on a JSON-RPC error.
- `request(method, params, { headers?, meta?, clientCapabilities?, path? })` returns `{ status, body, headers }` for protocol-level assertions; `raw(body, { method?, headers?, path? })` sends anything.
- `mcp.endpoint` is the full URL, to point a real MCP client at it.

## Rules

- Expose only what an external client may call: list tool classes explicitly and use `deny` for the rest. A tool marked `exposeToMindsets: false` is still exposed if you list its class here.
- Always guard a server that reaches user data; tools must still check `Auth` themselves.
- Tool names should be 1–128 chars of `A-Z a-z 0-9 _ - .` (the runner warns otherwise).
- Don't rely on anything from a previous request — no sessions exist.
