---
name: wabot-mcp
description: Use when exposing a Wabot app to MCP clients (Claude, ChatGPT, Cursor, IDEs, other agents) as a Model Context Protocol server. Covers @mcpServer (Streamable HTTP, MCP revision 2026-07-28, stateless), reusing @tools classes as MCP tools, @toolOptions (title, behavior hints, structured output), McpContent (images, audio, resource links), a note for the model next to a result (withNote), progress and cancellation through McpRequestContext, asking the user mid-call with elicitation (request.elicit forms from validated classes, request.elicitUrl, canElicit, MCP_STATE_SECRET), files from the person through one-time upload links (Uploads, curl -T, the upload page, uploadFile from a widget drop zone, UploadStore / LocalUploadStore, WABOT_PUBLIC_URL), using the app's own LLM in a tool instead of sampling (sampling and roots are deprecated and not supported), resources and resource templates (@mcpResource, @mcpResourceTemplate), dynamic paginated resource lists from repositories (@mcpResourceList), resource subscriptions and change notifications (subscriptions/listen, McpNotifier.resourceUpdated / resourcesListChanged, Postgres LISTEN/NOTIFY across instances, MCP_KEEPALIVE_SECONDS), prompts (@mcpPrompt), argument autocompletion (completion/complete: automatic from @isIn/@isBoolean, @mcpCompletion for values from your data), widgets / MCP Apps (defineWidget in *.widget.tsx, @mcpWidget, live views that follow changes, one view per thing, useToolResult/useWidget hooks), guards and @rateLimit on the server class, OAuth 2.1 resource server (oauth, MCP_OAUTH_*, @mcpScopes, McpAccessToken), connecting clients (Claude Code, Cursor, claude.ai, ChatGPT) by URL — no stdio, allowedOrigins, cache hints, error mapping, per-request logs (wabot:mcp), and createMcpHarness for tests. Tools themselves are written as in wabot-mindset; auth guards come from wabot-auth.
---

# MCP servers

`@mcpServer` publishes an app over the **Model Context Protocol**, so any MCP client — Claude, ChatGPT, Cursor, an IDE, another agent — can discover and use it:

- **tools** — `@tools` classes, the same ones a mindset or an agent uses;
- **resources** — data the client reads by URI (`@mcpResource`, `@mcpResourceTemplate`), listed from your repositories (`@mcpResourceList`);
- **prompts** — prompt templates the user picks, usually as slash commands (`@mcpPrompt`);
- **widgets** — interactive views (MCP Apps) the host renders next to a tool result (`defineWidget`, `@mcpWidget`).

Everything ships from the root entry (`@wabot-dev/framework`); no extra package to install.

The server speaks **MCP revision 2026-07-28** over **Streamable HTTP**: stateless (no `initialize` handshake, no sessions), one `POST` endpoint, every request carries its protocol version and client capabilities. It scales behind a plain load balancer — no sticky sessions. Clients that only speak 2025-11-25 or earlier get an `UnsupportedProtocolVersion` error (`-32022`) listing `2026-07-28`; current SDKs and clients negotiate it. There is no stdio transport: every client, local or remote, connects by URL (see [Connecting clients](#connecting-clients)).

## Declaring a server

```typescript
import {
  description,
  isNumber,
  isString,
  jwtGuard,
  mcpPrompt,
  mcpResource,
  mcpResourceTemplate,
  mcpServer,
  rateLimit,
  toolOptions,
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
  @toolOptions({ title: 'Find order', readOnly: true, returns: OrderView })
  async findOrder(args: FindOrderArgs): Promise<OrderView> {
    return this.orders.find(this.auth.require().userId, args.id)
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
export class ShopMcpServer {
  constructor(private catalog: CatalogService) {}

  @mcpResource({ uri: 'shop://catalog', description: 'Products for sale' })
  products() {
    return this.catalog.all() // objects are sent as JSON
  }

  @mcpPrompt({ description: 'Draft a reply to a customer' })
  reply(args: ReplyArgs) {
    return `Draft a friendly reply to: ${args.message}`
  }
}
```

The runner discovers `@mcpServer` classes like controllers and mounts each on the shared HTTP server (`PORT`), next to REST and UI routes. Manually: `runMcpServers([ShopMcpServer])`, or `registerMcpServers(...)` to mount without opening the port.

`IMcpServerConfig`:

| Field                                                   | Purpose                                                                                       |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `path`                                                  | Endpoint path. Default `/mcp`. Two servers cannot share one                                   |
| `name`, `version`, `title`, `description`, `websiteUrl` | `serverInfo` shown by clients                                                                 |
| `instructions`                                          | Guidance for the model about the server as a whole (don't repeat tool descriptions)           |
| `tools`                                                 | `@tools` classes to expose                                                                    |
| `allow` / `deny`                                        | Expose only / never these tools (class or method name), as for agents                         |
| `allowedOrigins`                                        | Browser origins allowed to call the endpoint (exact match, `['*']` for any). Default: none    |
| `cache: { ttlMs?, scope? }`                             | Cache hints on discovery and every list. Default 5 min; `private` when the server has a guard |
| `bodyLimit`                                             | Largest request body. Default `4mb`                                                           |

`server/discover` advertises only what the server has: `tools` when it lists tool classes, `resources` when it has resource methods, `prompts` when it has prompt methods. Methods for a capability the server does not have answer `-32601`.

### Keeping the agent brief

The client's model writes every answer, from what the server gives it. Seen in claude.ai: long answers, explanations of how the app works, offers to "check which one". What helps:

- Say how to answer, once, in `instructions`: "in one or two short sentences, say what changed or the one thing you need from the person; results and views already show the details: do not repeat them, do not explain how the app works unless asked, and do not end by offering more help".
- Rules in `instructions` and descriptions come back to the person almost word for word ("no email goes to it until someone confirms whose it is"). Write them short.
- A result that says "tell the person what would happen" gets a full narration: ask for the decision instead ("nothing changed yet: ask in one line whether to import").
- Give the specifics in the result (which phone, which contacts): with only a count, the model offers to go and look.
- A one-line `summary` next to the structured data gives the model something short to relay.

## Tools

Every `@description` method of the listed `@tools` classes becomes an MCP tool: the method name is the tool name, `@description` its description, and the args class (validators + `@description` per property) its `inputSchema`, in declaration order. Write tools exactly as for a mindset (see `wabot-mindset` and `wabot-validation`).

### `@toolOptions`

Optional, next to `@description`:

| Option                                               | MCP result                                                                                               |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `title` (a string, or `(container) => string`)       | Display name people see                                                                                  |
| `readOnly`, `destructive`, `idempotent`, `openWorld` | `annotations` (`readOnlyHint`, …): clients use them to decide whether to ask the user before a call      |
| `returns: Model` / `returns: [Model]`                | `outputSchema` from the model's validators; each result carries `structuredContent` (+ the JSON as text) |
| `icons: [{ src, mimeType?, sizes?, theme? }]`        | `icons`                                                                                                  |

A tool has three texts, each for someone else:

- **`name`**: the method name (`createLeadForm`). The identifier the model calls, and what clients store a person's "always allow" under. It never changes and is never translated.
- **`title`**: what people see as the tool's name in their client. claude.ai shows it on every call. Write it in the language of the people who use the app (`'Crear formulario'`). A function is called when the tools are listed, with the container, for a title that depends on configuration: `title: (c) => c.resolve(AppTexts).createLeadForm`.
- **`@description`**: what the model reads to decide when and how to call the tool.

Hints are UX, never security: a client may ignore them, so guards and checks still belong in the tool. With `returns`, the returned value is validated before it leaves and **only the model's declared fields are sent** — what the advertised `outputSchema` allows. A value that breaks the model becomes a tool error (`INVALID_TOOL_OUTPUT`): the tool has a bug, and the client never receives data that contradicts the schema. That filter honours the schema; it is not a substitute for mapping — return a DTO anyway.

### What a tool returns

- A plain value — the same text a mindset's model sees: strings as is, numbers/booleans stringified, objects as JSON, `undefined` as `success`. Return DTOs mapped with `Mapper`, never entities:

```typescript
class OrderDto {
  @isString() @description('Order id') id!: string
  @isString() @description('paid, shipped or delivered') status!: string
  @isNumber() @description('Total in cents') total!: number
  @isDate() @description('When it was placed') createdAt!: Date
}

@tools()
export class OrdersTools {
  constructor(
    private orders: OrderRepository,
    private auth: Auth<IShopAuth>,
    private mapper: Mapper,
  ) {}

  @description('Find one of my orders')
  @toolOptions({ readOnly: true, returns: OrderDto })
  async findOrder(args: FindOrderArgs) {
    const order = await this.orders.findOrThrow(args.id)
    if (order.customerId !== this.auth.require().userId)
      throw new CustomError({ httpCode: 404, message: 'Order not found' })
    return this.mapper.map(order, OrderDto)
  }
}
```

- `McpContent` — images, audio, links to resources or embedded resources, mixed with text:

```typescript
import { McpContent } from '@wabot-dev/framework'

@description('Render the sales chart for a month')
async salesChart(args: MonthArgs) {
  const png = await this.charts.render(args.month) // Uint8Array or Buffer
  return McpContent.of(
    `Sales for ${args.month}:`,
    McpContent.image(png, 'image/png'),
    McpContent.resourceLink({ uri: `shop://reports/${args.month}`, name: 'report' }),
  )
}
```

`McpContent.text`, `.image(bytes, mime)`, `.audio(bytes, mime)`, `.resourceLink({ uri, name, ... })`, `.resource({ uri, text | blob, mimeType? })`, `.of(...)` to combine. Bytes may be a `Uint8Array`/`Buffer` or a base64 string. A mindset calling the same tool gets the text blocks, with a placeholder for each image or audio block.

- `withNote(value, note)` — the value plus something the model must know about it, in the tool's words: what the person already sees, what to do next. The value is the result as always (checked against `returns`, sent as `structuredContent`); the note is a text block after it. Say it here rather than in the description when it depends on the result:

```typescript
import { withNote } from '@wabot-dev/framework'

@description('Show the template with its live preview')
@toolOptions({ readOnly: true, returns: TemplateDto })
@mcpWidget(TemplatePreview)
async showTemplate(args: ShowTemplateArgs) {
  const dto = this.mapper.map(await this.templates.findOrThrow(args.id), TemplateDto)
  return withNote(dto, 'The person sees this preview: do not repeat the subject or the body.')
}
```

Errors:

- Invalid arguments (failed validators) and exceptions thrown by the tool come back as a **tool error** (`isError: true`) with the description, so the model can correct itself — never as a protocol error. The model reads the message of a 4xx `CustomError` only, in development and production alike: anything else arrives as `Internal error` (plus its `humanMessage`) and the whole error goes to the log. Throw `CustomError({ httpCode: 4xx, message })` for refusals the model must act on (see `CustomError` in `wabot-ops`).
- An unknown or denied tool name is a protocol error (`-32602`).

### Progress and cancellation — `McpRequestContext`

Inject `McpRequestContext` into a tool (or a service it uses) for the request being served:

```typescript
@tools()
export class ImportTools {
  constructor(private request: McpRequestContext) {}

  @description('Import every row of a spreadsheet')
  async importSheet(args: ImportArgs) {
    const rows = await this.sheets.read(args.url, { signal: this.request.signal })
    for (const [i, row] of rows.entries()) {
      if (this.request.cancelled) return 'cancelled'
      await this.importRow(row)
      this.request.progress(i + 1, { total: rows.length, message: `row ${i + 1}` })
    }
    return `imported ${rows.length} rows`
  }
}
```

- `progress(n, { total?, message? })` sends `notifications/progress` while the call runs. It is a no-op when the client did not ask for progress; values that do not grow are dropped. The first one turns the HTTP response into an SSE stream, so calls that never report progress stay a single JSON response.
- `signal` aborts (and `cancelled` turns true) when the client cancels — on HTTP, by closing the connection. Pass it to `fetch` and drivers, or check `cancelled` between steps: the client will not read the result.
- Also: `requestId`, `method`, `protocolVersion`, `clientCapabilities`, `clientInfo` (self-reported — logs only, never authorization), `progressToken`.

`McpRequestContext` exists only in the per-request container of an MCP request. A tool class that injects it cannot be resolved by a mindset or an agent, so keep MCP-only tools in their own class. Nothing persists between requests: state that spans calls travels as tool arguments (e.g. an id your tool returned earlier).

### Asking the user — elicitation

A tool, a prompt or a resource method can stop to ask the user something through the client: a confirmation, a choice, missing data. Declare the form as a class with validators, like any arguments class, and `await request.elicit(...)`:

```typescript
export class CancelReason {
  @isIn(['changed my mind', 'too slow', 'other'])
  @description('Why')
  reason: string = 'changed my mind' // field initializers are the form's defaults
}

@tools()
export class OrderMcpTools {
  constructor(
    private request: McpRequestContext,
    private orders: OrderService,
  ) {}

  @description('Cancel an order, after the user confirms')
  async cancelOrder(args: OrderIdArgs) {
    const order = await this.orders.findOwned(args.id) // reads are fine: they run every round
    const answer = await this.request.elicit(CancelReason, {
      message: `Cancel order ${order.number} (${order.total})?`,
    })
    if (answer.action !== 'accept') return 'The order was kept' // Accept is the yes
    await this.orders.cancel(order.id, answer.content.reason) // side effects only after the answers
    return 'Order cancelled'
  }
}
```

How it runs — there is no session (MCP's multi round-trip requests):

1. The first time, `elicit` stops the method and the client receives `input_required` with the form (`elicitation/create`) and a signed `requestState`.
2. The client shows the form and retries the same call with the answer.
3. The method runs **again from the start**; this time `elicit` resolves with what the user did. Several questions take one round each, and earlier answers are kept; questions inside one `Promise.all` go out together.

So everything before an `elicit` runs once per round: reads are fine, but writes, emails and charges go after the last question.

- The result is `{ action: 'accept', content }` (`content` is a validated instance of the class) or `{ action: 'decline' | 'cancel' }`. Handle all three. Content that fails the validators is asked again; the method never sees it.
- **The client's Accept / Decline buttons are the yes and the no.** A plain confirmation is a form with no fields — `class DeleteConfirmation {}` and `if (answer.action !== 'accept')`. Never add a "tick to confirm" checkbox: people press Accept and leave it unticked (seen with Claude Code), so the action silently doesn't happen. Fields are for data you need: a reason, a date, a choice.
- Forms are flat: strings (`@isString`, `@isDate` → date-time, `@isEmail` → email, `@isUrl` → uri, `@matches`), numbers, booleans, `@isIn` enums and `@isArray()` + `@isIn` multi-selects. `@description` is the field help. A field initializer is the field's default and makes it optional, as `@isOptional` does. A `@matches` pattern is not sent to the client, which has no way to show it; the answer is checked against it when it comes back. A nested `@isModel` or `@isOneOf` throws.
- **Never ask for passwords, API keys, tokens or payment data in a form.** Send the user to a page of yours instead: `await request.elicitUrl({ message, url })` returns `'accept' | 'decline' | 'cancel'`. Accepting means they agreed to open it, not that they finished: check your own state (e.g. the stored third-party token) and, if it is not there yet, return a message or ask again with another `key`. That page must verify that whoever opens it is the same user (session cookie / same `sub`) — never put personal data or a pre-authenticated link in the URL.
- A client that did not declare elicitation gets a `-32021` protocol error (missing client capability), never a form. Use `request.canElicit()` (or `canElicit('url')`) to do something else for those clients — e.g. proceed without confirming a harmless action, or refuse a destructive one with a message.
- Each question is found by its position in the request (`input-1`, `input-2`, …) and an answer only counts for the exact question it was given to (same form, same message). If which questions you ask depends on data that can change between rounds, pass a stable `key: 'confirm-cancel'`.
- Retried results are never cached (`ttlMs: 0` on resource reads).

`requestState` travels through the client, so it is HMAC-signed, bound to the caller (the OAuth subject, or what the guard put in `Auth`) and to the request (method, name and arguments), and expires. Set a shared secret whenever more than one instance serves the app:

```bash
MCP_STATE_SECRET=<long random string>  # same value on every instance; without it each process uses its own key and a retry that lands on another instance (or after a restart) fails
MCP_STATE_TTL_SECONDS=900              # optional: how long the user has to answer (default 15 min)
```

### Files from the person — `Uploads`

A tool that needs a file (a spreadsheet to import, a document) never takes its content as a tool argument: the model would have to copy every byte into the call, and it truncates or invents. It hands out an **upload link** instead: one file, once, within 15 minutes. The same link works for every client:

- an agent that runs commands sends it with `curl -T "<file>" "<url>"`. That includes Claude Code and claude.ai with code execution, which has the files attached to the chat in its sandbox (seen: it uploads them itself). The link ends with `/`, so curl appends the file's name and the file keeps it;
- a person opens the link in the browser and gets a page to pick or drop the file (in their browser's language);
- a widget sends it from a drop zone (`uploadFile`), in hosts that render views (claude.ai).

**Two tools, not one.** A host renders the view on every call of a tool linked to it, even when the agent then uploads the file itself: the person sees a drop zone for a file they already gave. So one tool returns the link without a view, for the agent that has the file, and another opens the drop zone, for when the person still has to give it. The descriptions tell the model which is which.

```typescript
import { Uploads } from '@wabot-dev/framework'

@tools()
export class ImportTools {
  constructor(
    private uploads: Uploads,
    private me: McpTeammate,
    private mapper: Mapper,
  ) {}

  @description(
    'Get a link to upload a contact list (.xlsx or .csv) when you have the file: attached in ' +
      'the chat or on your disk. Upload it yourself with curl -T "<file>" "<url>", then call ' +
      'previewContactImport',
  )
  @toolOptions({ returns: UploadLinkDto })
  async getContactUploadLink() {
    return this.mapper.map(await this.link(), UploadLinkDto) // id, url, expiresAt, accept, maxBytes
  }

  @description(
    'Show the person a drop zone to upload their contact list, when they have not given you ' +
      'the file. If you have it, use getContactUploadLink instead',
  )
  @toolOptions({ returns: UploadLinkDto })
  @mcpWidget(UploadDrop)
  async askForContactList() {
    return this.mapper.map(await this.link(), UploadLinkDto)
  }

  @description('Whether the file arrived (the view asks)')
  @toolOptions({ returns: UploadStatusDto }) // structuredContent, for the view
  @mcpWidget(UploadDrop, { visibility: ['app'] })
  async contactUploadStatus(args: UploadIdArgs) {
    const file = await this.uploads.find(args.uploadId, { owner: this.me.id })
    return { arrived: !!file, name: file?.name }
  }

  @description('Read the uploaded list and show what would be imported, without importing')
  async previewContactImport(args: UploadIdArgs) {
    const { file, bytes } = await this.uploads.read(args.uploadId, {
      owner: this.me.id,
      purpose: 'contacts-import',
    }) // 404 for the model while nothing arrived
    // parse, validate, summarize; act in another tool, after the person confirms
  }

  private link() {
    return this.uploads.create({
      owner: this.me.id, // only this person reads the file
      purpose: 'contacts-import', // and only for this
      accept: ['.xlsx', '.csv'],
      maxBytes: 5 * 1024 * 1024, // default 10 MB
    })
  }
}
```

- `create({ owner, purpose, accept?, maxBytes?, ttlSeconds? })` returns `{ id, url, expiresAt, accept, maxBytes }`. Nothing is stored until the file arrives: the link carries what it allows, signed with `WABOT_SECRETS_KEY` (required). A second file to the same link is refused (409), and so are other extensions (415), a renamed file of another kind (an `.xlsx` must be a real one), files over the size (413) and expired links (410).
- `find(id, { owner, purpose? })` says whether it arrived (`undefined` while not, or for someone else); `read(id, …)` gives `{ file, bytes }` (`file.name`, `size`, `contentType`, `receivedAt`). The name comes from the `X-File-Name` header, else the path curl appends, else `?name=`; with none, from what the bytes are (`archivo.xlsx`, `archivo.csv`).
- `delete(id)` when you are done with it; files nobody deleted go away after 24 hours.
- Links point to `WABOT_PUBLIC_URL` (the address people reach: your domain, or the ngrok URL in development), else `MCP_TEAMS_URL`, else `http://localhost:<PORT>`. Behind a proxy or tunnel set it, or the link points to localhost.
- Where files are kept is `UploadStore`: `run()` registers `LocalUploadStore` (the app's disk, `WABOT_UPLOADS_DIR`, default `.wabot/uploads`), fine for one instance; harnesses use `MemoryUploadStore`. To keep them elsewhere, register your own subclass before `run()`: `container.register(UploadStore, { useClass: MyStore })`. A store clients upload to directly (a bucket with presigned URLs) implements `directUrl()`, and links point there instead of the app.
- The route is `/_wabot/uploads/<token>/` (`PUT`, `GET` for the page, `OPTIONS` for CORS). `run()` and `registerMcpServers` mount it; without them, `mountUploads(app)`.

The drop zone is a widget with `uploads: true`, which adds the app's public origin to its `csp.connectDomains`; `uploadFile` (from `@wabot-dev/framework/ui`) sends the file with progress. When the person sends it, tell the model, which never sees the view. While it waits, the view can ask the app-only status tool now and then, so a file that arrives another way (the agent's curl, the browser page) shows as arrived instead of an empty drop zone:

```tsx
// UploadDrop.widget.tsx
import {
  defineWidget,
  uploadFile,
  useEffect,
  useState,
  useToolResult,
  useWidget,
} from '@wabot-dev/framework/ui'

function UploadDrop() {
  const ticket = useToolResult<UploadLinkDto>()?.structuredContent
  const widget = useWidget()
  const [arrived, setArrived] = useState<string>()
  useEffect(() => {
    if (!ticket || arrived) return
    const timer = setInterval(async () => {
      const { structuredContent: status } = await widget.callTool<{
        arrived: boolean
        name?: string
      }>('contactUploadStatus', { uploadId: ticket.id })
      if (status?.arrived) setArrived(status.name)
    }, 3000)
    return () => clearInterval(timer)
  }, [ticket?.id, arrived])
  if (!ticket) return null
  if (arrived) return <p>Llegó {arrived}</p>
  const send = async (file: File) => {
    const sent = await uploadFile(ticket.url, file) // { onProgress }; UploadFileError has .code
    setArrived(sent.name)
    await widget.sendMessage(`Ya subí ${sent.name} (upload ${ticket.id})`)
  }
  return (
    <input
      type="file"
      accept={ticket.accept.join(',')}
      onChange={(e) => send(e.currentTarget.files![0]!)}
    />
  )
}

export default defineWidget(UploadDrop, { uploads: true })
```

### Using an LLM inside a tool — no sampling

MCP sampling (asking the _client's_ model) and roots (the client's folders) are deprecated in 2026-07-28 and this framework does not implement them. A tool that needs a model calls the app's own, through an agent (`wabot-agents`) — the adapter comes from the provider API key the runner already detects:

```typescript
@tools()
export class TicketMcpTools {
  constructor(private agents: AgentFactory) {}

  @description('Classify a support ticket')
  async classify(args: TicketArgs) {
    const session = this.agents.for(TriageAgent).session(args.text)
    return await session.ask('How severe is this ticket?', Triage) // validated instance of Triage
  }
}
```

Files and folders the tool works on arrive as tool arguments or resource URIs, never as client roots: the server runs elsewhere and cannot read the user's disk.

## Resources

Data the client reads by URI, declared as methods of the `@mcpServer` class. The class is resolved per request, so its constructor can inject services, `Auth` and `McpRequestContext`.

```typescript
class OrderUri {
  @isNumber() // template variables are strings; they are converted to the declared type
  id!: number
}

@mcpServer({ tools: [OrdersTools] })
export class ShopMcpServer {
  constructor(
    private orders: OrderService,
    private mapper: Mapper,
  ) {}

  @mcpResource({ uri: 'shop://policies/returns', mimeType: 'text/markdown', ttlMs: 3_600_000 })
  returnsPolicy() {
    return readFileSync('docs/returns.md', 'utf8')
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://orders/{id}', description: 'One order' })
  async order(params: OrderUri) {
    const order = await this.orders.find(params.id)
    return order && this.mapper.map(order, OrderDto) // null → "Resource not found"
  }
}
```

- `@mcpResource({ uri, name?, title?, description?, mimeType?, size?, annotations?, icons?, ttlMs? })` — one fixed resource, listed by `resources/list`. The method takes no arguments. `uri` must be absolute (`scheme:...`); `name` defaults to the method name.
- `@mcpResourceTemplate({ uriTemplate, ... })` — a family of resources (RFC 6570), listed by `resources/templates/list`. `{var}` matches one path segment, `{+var}` may span `/`; other operators are refused at startup. The method gets the variables as a validated model (every required property must be a template variable — checked at startup) or as a plain record.
- `resources/read` tries the exact `@mcpResource` URI first, then the templates in declaration order; the first match answers.

Return values:

| Returned                | Contents                                                      |
| ----------------------- | ------------------------------------------------------------- |
| `string`                | text, `mimeType` default `text/plain`                         |
| `Uint8Array` / `Buffer` | base64 `blob`, default `application/octet-stream`             |
| any other value         | JSON text, default `application/json`                         |
| `McpResourceContents`   | several entries, each with its own `uri`, `mimeType`, `_meta` |
| `null` / `undefined`    | `-32602` "Resource not found" with `data.uri`                 |

Values are sent as they are returned — nothing is mapped for you. Return a DTO (`mapper.map(entity, Dto)`, see `wabot-validation`), never an entity: it would go out as `{ "data": { … } }` with every stored field.

```typescript
return McpResourceContents.of(
  McpResourceContents.text(readme, { uri: 'repo://README.md', mimeType: 'text/markdown' }),
  McpResourceContents.blob(logo, { uri: 'repo://logo.png', mimeType: 'image/png' }),
)
```

A variable that fails validation also answers "Resource not found" (with `data.issues`). A `CustomError` with a 4xx `httpCode` thrown by the method answers `-32602` with its message; anything else is an internal error. `ttlMs` (default `0`, re-read every time) is the cache hint of each read; the cache scope is the server's.

Validate every URI-derived value as untrusted input: a `{+path}` variable can contain `..`, so never join it onto a filesystem path without checking.

### Listing resources — `@mcpResourceList`

A template's resources do not show up in `resources/list` on their own. To list the ones that exist — the user's orders, a project's files — add a list method and name the template's method:

```typescript
@mcpServer({ tools: [OrdersTools] })
@jwtGuard()
export class ShopMcpServer {
  constructor(
    private orders: OrderRepository,
    private auth: Auth<IShopAuth>,
    private mapper: Mapper,
  ) {}

  @mcpResourceTemplate({ uriTemplate: 'shop://orders/{id}', mimeType: 'application/json' })
  async order(params: OrderUri) {
    const order = await this.orders.find(params.id)
    if (order?.customerId !== this.auth.require().userId) return null
    return this.mapper.map(order, OrderDto)
  }

  @mcpResourceList('order', {
    pageSize: 50,
    entry: (order: Order) => ({ params: { id: order.id }, title: `Order ${order.number}` }),
  })
  myOrders(page: IPageOptions) {
    return this.orders.findByCustomerId(this.auth.require().userId, page) // a repository page, as is
  }
}
```

- The method receives `{ limit, cursor? }` (`IPageOptions`) and returns a page `{ items, nextCursor? }` (`IPage`) or a plain array. That is exactly what `findPage(page)` and a paginated `find…By(…, page)` return, so a repository answers directly.
- Each item is an entry `{ params | uri, name?, title?, description?, mimeType?, size?, annotations?, icons? }`, or anything the `entry` option maps to one. With `params` the URI is built from the template (`{var}` percent-encoded, `{+var}` keeping `/`); a `uri` must match the template. `name` defaults to the URI; `mimeType`, `annotations` and `icons` default to the template's.
- `resources/list` pages through the fixed resources and then every list in declaration order, with its own cursor wrapping the list's. `pageSize` (default 100) is the `limit` passed to the method; `ttlMs` (default `0`) is the cache hint of a page, and a page takes the shortest TTL of what it holds.
- **Filter by the caller.** A list method answers for whoever asks: scope the query to `auth.require()` like any tool. The read method must check it too — a client can read any URI, listed or not.
- Naming a method that is not a template fails at startup; an item outside the template is an internal error.

### Notifying changes — `McpNotifier`

Clients can keep a stream open (`subscriptions/listen`) to hear when a resource they read changes, or when `resources/list` changes. The framework holds those streams; the app only says what changed, wherever it changes — a REST endpoint, a command handler, a tool — after saving it:

```typescript
@commandHandler(ShipOrderCommand)
export class ShipOrderHandler implements ICommandHandler<ShipOrderCommand> {
  constructor(
    private orders: OrderRepository,
    private notifier: McpNotifier,
  ) {}

  async handle(command: ShipOrderCommand) {
    const order = await this.orders.findOrThrow(command.data.orderId)
    order.ship()
    await this.orders.update(order)
    await this.notifier.resourceUpdated(`shop://orders/${order.id}`) // subscribers re-read it
    await this.notifier.resourcesListChanged(ShopMcpServer) // an @mcpResourceList changed
  }
}
```

- `resourceUpdated(uri)` reaches the streams watching that exact URI. `resourcesListChanged(Server?)` reaches the streams listening for list changes of that server (all servers without an argument); every client then re-lists and sees its own list.
- **Across instances**: with `DATABASE_URL`, notifications travel through Postgres `LISTEN/NOTIFY`, so a change saved on one instance reaches clients connected to any other. Each instance holds one pooled connection for it while it has open streams. Without a database they stay in the process.
- Notifications are hints with no data: one lost while a connection recovers costs a stale view until the next read, an extra one costs a re-read.
- **Only what the caller can read**: when a stream opens, each URI it asks for is read once, as that caller (guards, `Auth`); URIs that fail are left out of the acknowledgment and never notified. Lists notify only on servers with an `@mcpResourceList` (`listChanged` capability). Prompts never change at runtime, and neither do tools — except on a server with `@mcpTeam` (see `wabot-mcp-teams`), where each member's list follows their role: there `toolsListChanged` is offered and a member's streams are told when their role changes.
- Streams sit behind the server class's guards, send a keep-alive comment every 25 s (`MCP_KEEPALIVE_SECONDS`) so proxies keep them open, and end with the spec's completion result on graceful shutdown. At most 100 URIs per stream.

## Prompts

```typescript
class ReplyArgs {
  @isString()
  @description('Message from the customer')
  message!: string

  @isString()
  @isOptional()
  @description('Tone of the reply')
  tone?: string
}

@mcpPrompt({ title: 'Reply to customer', description: 'Draft a reply to a customer message' })
reply(args: ReplyArgs) {
  return `Draft a ${args.tone ?? 'friendly'} reply to: ${args.message}`
}
```

- `@mcpPrompt({ name?, title?, description?, icons? })` on a method of the `@mcpServer` class. `name` defaults to the method name.
- The args class becomes the prompt's `arguments` (name, `@description`, required unless `@isOptional`). Clients send every argument as a string; values are converted to the declared type (`@isNumber`, `@isBoolean`, `@isDate`) and validated. Invalid or missing arguments answer `-32602` with `data.issues`.
- Return a string (one user message), `McpContent` (one user message per block) or a list of `{ role: 'user' | 'assistant', content: string | McpContent | block }`.
- **Keep argument values to one word.** Claude Code runs a prompt as `/mcp__<server>__<prompt> arg1 arg2` and splits on spaces, quotes included, so no value can contain a space: use `@isIn(['short', 'bullets', 'detailed'])`, not `'one line'`, and prefer ids over free text. Clients with a form (claude.ai) don't have the limit.

## Completions — suggesting argument values

While the user fills in a prompt's arguments or a resource template's variables, clients ask for suggestions (`completion/complete`). Declared values complete by themselves: an argument with `@isIn([...])` suggests those values (the ones starting with what was typed first, then those containing it, ignoring case), and `@isBoolean()` suggests `true` / `false`. For values that live in your data, add a method with `@mcpCompletion(method, argument)`:

```typescript
class ReviewArgs {
  @isIn(['python', 'typescript', 'rust'])
  @description('Language of the code')
  language!: string // completes by itself

  @isString()
  @description('Framework it uses')
  framework!: string
}

@mcpServer({ name: 'shop' })
@jwtGuard()
@rateLimit({ limit: 60, windowSeconds: 60 }) // clients ask on every keystroke
export class ShopMcpServer {
  constructor(
    private orders: OrderRepository,
    private auth: Auth<{ userId: string }>,
  ) {}

  @mcpPrompt({ description: 'Review code' })
  review(args: ReviewArgs) { … }

  @mcpCompletion('review', 'framework')
  frameworks(value: string, context: IMcpCompletionContext) {
    // context.arguments: what the user already chose for the other arguments
    return (FRAMEWORKS[context.arguments.language ?? ''] ?? []).filter((f) => f.startsWith(value))
  }

  @mcpResourceTemplate({ uriTemplate: 'shop://orders/{id}' })
  order(params: OrderUri) { … }

  @mcpCompletion('order', 'id')
  async orderIds(value: string) {
    const page = await this.orders.findByCustomerId(this.auth.require().userId, { limit: 20 })
    return page.items.map((o) => o.id).filter((id) => id.startsWith(value))
  }
}
```

- `@mcpCompletion(method, argument)` names the `@mcpPrompt` or `@mcpResourceTemplate` method and one of its arguments (a template variable). Stack it to complete several arguments with one method; `context.argument` says which. A name that does not exist, or a second method for the same argument, fails at startup.
- The method gets what the user typed (`value`, a string) and `context.arguments` (strings). Return the matches best first — `string[]` or `{ values, total?, hasMore? }`. Only the first 100 go out; the framework adds `total` and `hasMore` for the rest.
- It runs like any method of the server class: per request, behind the class's guards and middlewares, with `Auth` and services injected. Suggest only what the caller may see — completions are a way to discover data.
- The server declares the `completions` capability when any argument has suggestions; otherwise `completion/complete` is `-32601`. An unknown prompt, template or argument answers `-32602`.

## Widgets — MCP Apps

A **widget** is an interactive view the host (Claude, ChatGPT, …) renders in a sandboxed iframe next to a tool's result — a card, a chart, a form — instead of plain text. It implements the MCP Apps extension (`io.modelcontextprotocol/ui`). You write a Preact component; the framework bundles it into one self-contained HTML document, serves it as a `ui://` resource and connects it to the host.

**1. The component** — the default export of a `*.widget.tsx` file (the file name is the widget's name, unique in the project). Same JSX setup as islands (see `wabot-ui`):

```tsx
// src/mcp/OrderCard.widget.tsx
import { defineWidget, useHostContext, useToolResult, useWidget } from '@wabot-dev/framework/ui'
import styles from './OrderCard.module.css'

function OrderCard() {
  const result = useToolResult<OrderView>() // undefined while the tool runs
  const host = useHostContext()
  const widget = useWidget()
  if (!result) return <p>Loading…</p>
  const order = result.structuredContent!
  return (
    <section class={styles.card} data-theme={host.theme}>
      <h2>Order {order.id}</h2>
      <button onClick={() => widget.callTool('refreshOrder', { id: order.id })}>Refresh</button>
      <button onClick={() => widget.sendMessage(`Cancel order ${order.id}`)}>Cancel…</button>
    </section>
  )
}

export default defineWidget(OrderCard, { title: 'Order', prefersBorder: true })
```

**2. Link it to tools** with `@mcpWidget` next to `@description` (in the `@tools` class):

```typescript
import OrderCard from './OrderCard.widget'

@description('Show an order')
@toolOptions({ returns: OrderView, readOnly: true }) // structuredContent → the widget's data
@mcpWidget(OrderCard)
findOrder(args: FindOrderArgs) { ... }

@description('Reload an order (called by the widget)')
@toolOptions({ returns: OrderView })
@mcpWidget(OrderCard, { visibility: ['app'] }) // hidden from the model
refreshOrder(args: FindOrderArgs) { ... }
```

`@mcpWidget(Widget, { visibility?, live? })`: `visibility` says who may call the tool (`['model', 'app']` by default; `['app']` hides it from the model); `live` keeps the open view current — see "One view per thing" below.

Nothing else to register: the server advertises the `resources` capability, lists `ui://<server name>/<widget name>` (mimeType `text/html;profile=mcp-app`) and adds `_meta.ui.resourceUri` to the linked tools.

Hooks and API (all from `@wabot-dev/framework/ui`, re-render when the host sends data):

| Hook                    | Returns                                                                                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useToolResult<S>()`    | `{ content, structuredContent?: S, isError?, _meta? }` once the call finished; undefined while it runs                                                                             |
| `useToolInput<T>()`     | The tool's arguments, once the host sent them                                                                                                                                      |
| `useToolInputPartial()` | Arguments while the model is still writing them (previews only)                                                                                                                    |
| `useToolCancelled()`    | The reason, if the host cancelled the call                                                                                                                                         |
| `useLiveRefresh()`      | `{ active, changedAt }` for a `live` view: whether it keeps its result current, and when a refresh last brought a change (to flash "Updated")                                      |
| `useHostContext()`      | `theme`, `displayMode`, `locale`, `timeZone`, `platform`, `containerDimensions`, `safeAreaInsets`, `styles`                                                                        |
| `useWidget()`           | `callTool(name, args)`, `readResource(uri)`, `sendMessage(text)`, `updateModelContext({ content?, structuredContent? })`, `openLink(url)`, `requestDisplayMode(mode)`, `connected` |

`structuredContent` is for the view and never reaches the model; `content` (the text) is what the model reads — declare `returns` so the widget gets typed data. The runtime applies the host's theme (`data-theme` and `color-scheme` on `<html>`) and design tokens (`--color-*`, `--font-*` CSS variables) to the document, and reports the content size so the host fits the iframe.

`defineWidget(Component, options)`:

| Option                                                                       | Purpose                                                                                                              |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `title`, `description`                                                       | Of the `ui://` resource                                                                                              |
| `csp: { connectDomains?, resourceDomains?, frameDomains?, baseUriDomains? }` | Origins the view may `fetch` / load images, scripts, fonts from / frame. Default: none — the host blocks the network |
| `permissions: { camera?, microphone?, geolocation?, clipboardWrite? }`       | Asked of the host, which may refuse: feature-detect                                                                  |
| `prefersBorder`                                                              | Ask for a border and background (`true`) or none (`false`)                                                           |
| `domain`                                                                     | Dedicated sandbox origin, in the format a specific host documents                                                    |
| `uploads`                                                                    | The view sends files to upload links (`uploadFile`): the app's public origin joins `connectDomains`                  |

### One view per thing — `live`

Every call of a tool linked to a widget adds another copy of the view to the chat, and **the model never sees the views**. So when a tool that creates or edits also opens the view, the model calls a "show" tool right after, "to show it" — two copies — and each edit adds one more. Seen in claude.ai, even with descriptions saying the preview was already on screen. The flow that works:

- Link the widget to **one read-only tool that shows the thing**, with `live: true`. The copy the person keeps open (inline, or expanded beside the chat) calls that tool again, with the same arguments, and re-renders when the result changed: every 2 s while things change, every 10 s after 5 quiet minutes, paused while the page is hidden, stopped after 5 failed calls in a row (tune with `live: { everyMs, slowEveryMs, slowAfterMs, maxFailures }`). `useToolResult()` always returns the latest result.
- Tools that create or edit **don't** link the widget. The one that creates asks for the show tool in its description ("Then call showForm once: the person gets a live preview"); the ones that edit say that the open view refreshes by itself and that the show tool must not be called again.
- Say in descriptions and server `instructions` what the person already sees. Never "show the person the result" or "after each change, show the preview": the model takes it literally — it called the show tool again after every change, and opened the page in its own browser to check it.
- Leave out of edit results what the person already has on screen, like a public URL they got a minute ago: the model repeats what it reads.
- A choice that changes what an open view shows — which contact a preview is filled with, a filter — cannot go in the show tool's arguments: the view repeats them as they were. Keep it on the server per caller (keyed by the teammate's id), set it with a tool of its own ("Fill the preview with this contact's data; the preview on screen refreshes by itself"), and have the show tool read it.

```typescript
@description('Create a form. Then call showForm once: the person gets a live preview with its URL, and later changes refresh it')
@toolOptions({ returns: FormView })
createForm(args: CreateFormArgs) { ... }

@description('Change the look of a form. The preview the person has open refreshes by itself: do not call showForm again')
@toolOptions({ returns: SavedForm }) // no URL: they already have it
styleForm(args: StyleFormArgs) { ... }

@description('Show the person the live preview of a form, with its URL. Once after createForm, or for a form not on screen in this chat')
@toolOptions({ readOnly: true, returns: FormView })
@mcpWidget(FormPreview, { live: true })
showForm(args: FormIdArgs) { ... }
```

The framework checks what it can: `live` needs `@toolOptions({ readOnly: true })`, since the view repeats the call, and a `visibility` that includes `app`; intervals are at least 1 s. At startup it warns, with these tips, when a widget opens from more than one tool the model can call. It never adds text to your descriptions: writing them is your part.

`live` is a wabot extension over MCP Apps: the timing travels in the tool's `_meta['dev.wabot/live']` and, with the tool name and arguments, in each result's `_meta`. Each refresh is a real tool call through the host (keep the tool cheap). A host that does not let views call tools just shows the first result.

Rules for widgets:

- The view runs in a sandbox with **no network by default**: get data from the tool result or `callTool`, not from `fetch` (declare `csp.connectDomains` if you must). Everything you import — components, CSS modules, small images (inlined as data URLs) — is bundled into the document.
- Server code never runs in the widget: import only from `@wabot-dev/framework/ui` and browser-safe modules.
- Tools must still return a meaningful text: clients that cannot render widgets (and the model) only see `content`. Those clients get the tools without `_meta.ui`, and app-only tools (`visibility: ['app']`) are hidden from them.
- An app-only tool is still a tool any client of the endpoint can call: guard and validate it like the rest.
- `sendMessage` only from a user's click, and expect it can fail: claude.ai asks the user to allow each message and shows it as the app's words, not the user's, so write it as the widget speaking ("The user rolled 1 and 3 in the dice widget"). It rejects if the host refuses — show that in the view.
- The model only saw the result of the call that opened the widget. When the user changes something in the view that the model should know — reloads, picks, edits — say it with `updateModelContext`, or the model answers from stale data (seen in claude.ai: the user re-rolled the dice, Claude kept quoting the first roll).

Build and dev: the runner discovers `*.widget.tsx` files and bundles a widget from source on every read (served with `ttlMs: 0`). The production build (`wabot build`) bundles each widget once, minified, and embeds its HTML in the server bundle — no assets to deploy.

Iterating against claude.ai: it keeps a connector's tool list after the server changes — it ignores `notifications/tools/list_changed`, the `ttlMs` cache hint and `serverInfo.version` (seen here, and reported in [anthropics/claude-ai-mcp#45](https://github.com/anthropics/claude-ai-mcp/issues/45) and [#1182](https://github.com/anthropics/claude-ai-mcp/issues/1182); the list expires on its own after an hour or more). After changing tools, refresh it by hand: Settings → Connectors → the connector's ⋮ menu → **Refresh tools list**, then start a new chat (an open chat keeps the tools it started with); disconnecting and connecting also works. Each widget's URI carries a hash of its HTML (`ui://shop/OrderCard?v=3f9a…`, any version reads the current one), so once the list is refreshed the host loads the new view instead of the copy it kept. Claude Code refreshes on `/mcp` → reconnect. To see which tools a host calls while you iterate, add a middleware on the server class that logs `req.body.method` and `req.body.params?.name`.

## Auth, rate limits and other middlewares

Put guards and middlewares **on the server class**: they run, top to bottom, for every request to the endpoint — tools, resources and prompts alike — before any MCP processing, so an unauthenticated client gets `401` first.

- `@jwtGuard()` — `Authorization: Bearer <jwt>`. A refused request gets `401` with `WWW-Authenticate: Bearer`.
- `@apiKeyGuard()` — `Authorization: Api-Key <secret>`. Works with clients that let you set headers (Claude Code, Cursor, most SDKs).
- `@rateLimit(...)` — the spec requires rate-limiting tool calls; the default key is per-endpoint-per-IP, pass `key` to limit per user or key.
- Any `@middleware(X)`.

Tools and resource/prompt methods read the caller from `Auth<D>` as usual (`auth.require()`).

### OAuth 2.1 — `oauth`

Clients like Claude and ChatGPT connect to remote servers through **MCP authorization**: the server is an OAuth 2.1 resource server, the user signs in at your authorization server (Auth0, Keycloak, Entra ID, Cognito, WorkOS, …) and the client sends the access token it got. The framework is only the resource server: it never issues tokens.

```typescript
@mcpServer({
  tools: [OrdersTools],
  oauth: { requiredScopes: ['mcp:use'] }, // `true` to take everything from the env
})
export class ShopMcpServer {}
```

```bash
MCP_OAUTH_RESOURCE=https://mcp.example.com/mcp           # canonical URI of this server = token audience
MCP_OAUTH_AUTHORIZATION_SERVERS=https://auth.example.com # exact `iss` values, comma-separated
MCP_OAUTH_REQUIRED_SCOPES=mcp:use                        # optional
MCP_OAUTH_JWKS_URI=...                                   # optional: default from the issuer's metadata
```

What it does:

- Serves the protected-resource metadata (RFC 9728) at `/.well-known/oauth-protected-resource/<path>` — clients read it to find the authorization server.
- Requires `Authorization: Bearer <token>` on every request, before anything else. The token must be a JWT signed with a key from the authorization server's JWKS (found through its RFC 8414 / OpenID metadata, cached, refetched on key rotation), issued by a listed issuer, for this server's `resource` as audience, and not expired. Only asymmetric algorithms (RS*, PS*, ES*).
- No token or an invalid one → `401` with `WWW-Authenticate: Bearer resource_metadata="…", scope="…"` (plus `error="invalid_token"`); a token without the required scopes → `403` `error="insufficient_scope"`. That challenge is what makes the client start or step up the sign-in.
- Assigns `Auth` with the token's claims (`authInfo: (token) => ({ userId: token.subject })` to shape it) and registers `McpAccessToken` (`scopes`, `subject`, `clientId`, `claims`) in the request container.

The token's `aud` must hold `MCP_OAUTH_RESOURCE`. Clients send it as the `resource` parameter, but some authorization servers ignore it — Keycloak does: add an Audience mapper with that URL to the client scope clients request (e.g. a default `mcp:use` scope). Clients find the scope in the `401` challenge and register themselves (dynamic client registration, or a Client ID Metadata Document where the server supports it), so the authorization server must allow that for their redirect URIs: `https://claude.ai/api/mcp/auth_callback` for claude.ai and a loopback `http://localhost:<any port>/callback` for Claude Code.

Per-tool scopes: `@mcpScopes('orders:write')` next to `@description`. A call whose token lacks it gets `403 insufficient_scope` naming every scope the call needs, and the client re-authorizes with them. `scopeSatisfies(granted, required)` handles scope hierarchies. Code that runs a tool outside a request (see "Run a tool from code" in `wabot-agents`) reads them with `container.resolve(McpServerMetadataStore).getToolScopes(OrdersTools)` — a `Map` from function name to its scopes — and checks them itself: a direct call skips the server's authorization.

Other `oauth` fields: `scopesSupported` (default: required + every `@mcpScopes`), `algorithms`, `clockToleranceSeconds` (30), `resourceName`, `resourceDocumentation`, and `verifyToken(token) => claims` to replace JWT validation (opaque tokens checked by introspection — the audience check is then yours). Don't combine `oauth` with `@jwtGuard`/`@apiKeyGuard` on the same server: both would assign `Auth`. Never forward the client's token to other APIs (token passthrough is forbidden): call them with the server's own credentials.

### Teams — `@mcpTeam`

When the people using the server are a team — teammates connecting their own agents, a role per server, invitations — and there is no authorization server to reuse, put `@mcpTeam({ login: [passkey()], roles })` from `@wabot-dev/framework/mcp-teams` on the server instead of `oauth`: the app becomes its own authorization server, members sign in with passkeys and admins run the team from their agent. See `wabot-mcp-teams`.

In tests, register the settings instead of using env: `createMcpHarness({ servers, register: [[McpOAuthConfig, { resource, authorizationServers: [issuer] }]] })` and sign tokens with a test key served from a small local JWKS endpoint.

Requests carrying an `Origin` header that is not in `allowedOrigins` are refused with `403` (DNS-rebinding protection). Servers, CLIs and desktop clients send no `Origin` and are not affected. Allowed origins also get CORS headers and preflight answers.

## Connecting clients

Clients connect to the endpoint URL; nothing launches the app as a subprocess. The app is a server shared by all its clients — one process (or one deployment) for everyone, not one per client — so there is no stdio transport.

- **Claude Code**: `claude mcp add --transport http shop https://shop.example.com/mcp` (add `--header "Authorization: Bearer <token>"` for a `@jwtGuard` / `@apiKeyGuard` server; an `oauth` server makes it sign in on first use).
- **Cursor and other IDEs**: the URL in their MCP config (`"url": "https://shop.example.com/mcp"`).
- **claude.ai / Claude Desktop custom connectors, ChatGPT**: the URL; they connect from the cloud, so it must be public https (deploy it, or use a tunnel while developing). They authorize through `oauth`.
- **Local development**: with `npm run dev` running, a client on your machine (Claude Code, Cursor, the MCP Inspector) reaches `http://localhost:3000/mcp`.

## Protocol errors

JSON-RPC errors with the HTTP status the spec requires: `400` for bad `_meta`, headers or version, `404` for unknown methods, `405` for `GET`/`DELETE`, `413` for a body over `bodyLimit`. A guard or rate limit that refuses a request answers its own status (`401`, `403`, `429`) with JSON-RPC code `-32000` and `data.httpStatus`. Unexpected exceptions answer `500` / `-32603` "Internal error" and are logged; their message never reaches the client.

## What the client called — `wabot:mcp` logs

Each request logs one line on `wabot:mcp:debug`: the method, the tool / resource URI / prompt, the client (`clientInfo`), the caller (the authorization's `subject`: a member id or the token's `sub`, never an email), the duration and how it ended (`ok`, `tool error`, `refused 403`, `error -32602`, `failed`). Turn it on with `DEBUG=wabot:mcp:*` (or `WABOT_LOG_LEVEL=debug` in JSON) when you need to know what an agent actually did:

```
wabot:mcp:debug tools/call createDeal → ok 84ms
wabot:mcp:debug tools/call moveDeal → tool error 12ms
```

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
  const result = await client.callTool('findOrder', { id: 'A-1041' })
  assert.equal(result.isError, undefined)
  assert.deepEqual(result.structuredContent, { id: 'A-1041', status: 'paid' })

  const order = await client.readResource('shop://orders/1041')
  const prompt = await client.getPrompt('reply', { message: 'where is my order?' })
})
```

- `listResources()` follows `nextCursor` through every page; `listResourcesPage(cursor?)` returns one page with its `nextCursor`, `ttlMs` and `cacheScope`.
- `discover()`, `listTools()`, `callTool(name, args)`, `listResources()`, `listResourceTemplates()`, `readResource(uri)`, `listPrompts()`, `getPrompt(name, args)` return the result and throw `McpHarnessError` (with `.error.code`, `.error.data`) on a JSON-RPC error. Each takes `{ path }` for a server not on `/mcp`.
- `request(method, params, { headers?, meta?, clientCapabilities?, path? })` returns `{ status, body, headers, notifications }` for protocol-level assertions. Pass `meta: { progressToken: 't1' }` to receive progress: `notifications` holds what the server streamed before the result.
- `raw(body, { method?, headers?, path? })` sends anything.
- `client.listen({ resourceSubscriptions?, resourcesListChanged? })` opens a real stream and resolves once acknowledged: `subscription.acknowledged` is what the server agreed to, `await subscription.next(method?)` waits for the next notification, `subscription.notifications` holds them all, `close()` ends it from the client and `ended` resolves (with the completion result) when the server ends it. Drive changes with `mcp.container.resolve(McpNotifier)`.

  ```typescript
  const subscription = await mcp
    .as({ userId: 'u1' })
    .listen({ resourceSubscriptions: ['shop://orders/A-1'] })
  await mcp.container.resolve(McpNotifier).resourceUpdated('shop://orders/A-1')
  assert.equal((await subscription.next()).params.uri, 'shop://orders/A-1')
  await subscription.close()
  ```

- `completePrompt(name, argument, value, otherArgs?)` and `completeResource(uriTemplate, argument, value, otherArgs?)` return the `{ values, total?, hasMore? }` suggestions.
- `client.withElicitation((request, key) => answer, modes?)` — a client that declares elicitation (`['form', 'url']` by default) and plays the user: it answers each `input_required` round with the handler and retries until the call completes. `client.asked` records what the server asked (`{ key, request }`). Without a handler, `callTool`/`getPrompt`/`readResource` throw `McpHarnessInputRequired` (`.result` is the interim result); for step-by-step assertions use `request(...)` with `clientCapabilities: { elicitation: {} }` and send `requestState`/`inputResponses` yourself.

  ```typescript
  const client = mcp.as({ userId: 'u1' }).withElicitation(() => ({
    action: 'accept',
    content: { reason: 'too slow' },
  }))
  const result = await client.callTool('cancelOrder', { id: 'A-1041' })
  assert.equal(client.asked[0].request.params.message, 'Cancel order A-1041 (11.570)?')
  ```

- `mcp.withAppsSupport()` — a client that declares it renders widgets: it sees `_meta.ui`, app-only tools and the `ui://` resources (the default client does not). Pass `widgetFiles: [path]` to `createMcpHarness` so reading a `ui://` resource bundles the real widget.
- `createWidgetPreview(mcp.withAppsSupport(), { tool, arguments?, result?, hostContext? })` — see a view without an MCP client. It calls the tool (or takes `result`), reads its view as a host would, and returns `{ html, result, widgetHtml }`: `html` is a page that plays the host (the MCP Apps handshake, the input, the result). Write it to a file and open it in a browser. Its toolbar switches theme and display mode, and what the view asks the host (`sendMessage`, `openLink`, a tool call) is listed under it. A call to the same tool (a live view) gets the same result again; other tools are not available there.

```typescript
const preview = await createWidgetPreview(mcp.withAppsSupport(), {
  tool: 'showOrder',
  arguments: { id: 'A-1' },
  hostContext: { theme: 'dark', locale: 'es-CO' },
})
writeFileSync('tmp/order-preview.html', preview.html)
```

- `mcp.endpoint` is the full URL, to point a real MCP client at it.
- `mcp.upload(url, bytes | text, { name? })` sends a file to an upload link a tool handed out, as `curl -T` would, to the harness whatever origin the link names: `{ status, body }`.

## Rules

- Expose only what an external client may call: list tool classes explicitly and use `deny` for the rest. A tool marked `exposeToMindsets: false` is still exposed if you list its class here.
- Always guard a server that reaches user data (`oauth` for clients like Claude and ChatGPT, `@jwtGuard`/`@apiKeyGuard` for clients you configure); tools and resource methods must still check `Auth` themselves.
- Tools and resource methods return DTOs mapped with `Mapper` — never entities, which expose every stored field.
- Tool names should be 1–128 chars of `A-Z a-z 0-9 _ - .` (the runner warns otherwise).
- Don't rely on anything from a previous request — no sessions exist.
- Long tools report progress and honor `request.signal`.
- Call `McpNotifier` after the change is saved, with the exact URI clients read.
- `@mcpCompletion` methods filter by `Auth` like any other read, and a server that completes from your data has a `@rateLimit`.
- A file never travels as a tool argument (base64 or pasted text): hand out an upload link (`Uploads.create`) and read it in the next tool. The link for an agent that has the file goes in a tool without a view; the drop zone, in another. Show what will happen before acting on it, and act in another tool once the person confirms.
- A method that calls `request.elicit` runs again on every round: side effects go after the last question. Never ask for secrets in a form — use `elicitUrl`. Set `MCP_STATE_SECRET` when more than one instance serves the app.
