# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Wabot is a modern TypeScript framework for building AI-powered chatbots across multiple messaging platforms. Published as `@wabot-dev/framework` on npm. Documentation in Spanish, code in English.

## Development Commands

```bash
# Testing
npm run test:units              # Unit tests
npm run test:integration        # Integration tests (requires env vars)
npm run test:multiprocess       # Multiprocess tests
npm run test:bundle             # Bundles and runs a sample app (requires npm run build)

# Building
npm run build                   # Build with Rollup (sources emitted by TypeScript 7's tsc)
npm run types:check             # Type check with TypeScript 7 (see "TypeScript 7 toolchain")

# Code Quality
npm run fmt                     # Format with Prettier
npm run fmt:check               # Check formatting
```

## Architecture

### Three-Layer Architecture

```
src/
├── addon/      → Concrete implementations (swap-able)
│   ├── chat-bot/         → LLM adapters (OpenAI, Anthropic, Google, DeepSeek)
│   ├── chat-controller/  → Channels (Telegram, WhatsApp, Socket, Cmd)
│   ├── auth/             → Auth strategies (JWT, API Key)
│   └── async/            → Job backends (PostgreSQL)
│
├── feature/    → Business logic (abstract interfaces)
│   ├── chat-bot/         → ChatBot, Chat, ChatMemory, ChatItem
│   ├── chat-controller/  → Controller system, ChatResolver
│   ├── mindset/          → Bot personality, tools, prompts
│   ├── rest-controller/  → REST API endpoints
│   ├── async/            → Commands, Cron jobs, Job scheduling
│   └── pg/               → PostgreSQL base repository
│
└── core/       → Infrastructure (framework foundation)
    ├── injection/        → DI container (tsyringe)
    ├── entity/           → Entity base class
    ├── storable/         → Storable base class
    ├── validation/       → Decorator-based validation
    ├── repository/       → ICrudRepository interface
    └── description/      → Metadata description system
```

### Key Design Principle

**Metadata-Driven Architecture**: Decorators capture configuration at class/property definition time → MetadataStores maintain registries → Runtime code queries stores to dynamically wire components via DI.

## Core Patterns

### 1. MetadataStore Pattern

All feature configuration flows through singleton MetadataStores:

```typescript
// Pattern: Decorator → MetadataStore → Runtime Query
@singleton()
export class MyMetadataStore {
  private items = new Map<Function, IMyMetadata>()

  saveMetadata(metadata: IMyMetadata) {
    this.items.set(metadata.constructor, metadata)
  }

  getMetadata(ctor: Function): IMyMetadata | undefined {
    return this.items.get(ctor)
  }
}

// Decorator saves to store
export function myDecorator(config: IConfig) {
  return function (target: IConstructor<any>) {
    const store = container.resolve(MyMetadataStore)
    store.saveMetadata({ constructor: target, ...config })
  }
}
```

**Key MetadataStores:**

- `ValidationMetadataStore` - Property validators per model class
- `ControllerMetadataStore` - Chat controllers and channel mappings
- `ConnectableMetadataStore` - `@connectable` methods: the kinds of channel users can connect at run time (`src/feature/connected-channel`)
- `ChatBotMetadataStore` - ChatBot instances with mindsets
- `RestControllerMetadataStore` - REST endpoints and methods (and class-level middlewares, shared with MCP servers)
- `McpServerMetadataStore` - `@mcpServer` classes (MCP 2026-07-28 over Streamable HTTP, `src/feature/mcp`)
- `AsyncMetadataStore` - Commands, handlers, cron jobs
- `MindsetMetadataStore` - Mindset modules and tools
- `BehaviorMetadataStore` - `@mindset({ behavior })`: what users may change of a mindset, and its tests (`src/feature/behavior`)
- `DescriptionMetadataStore` - Property/method descriptions for AI tools

### 2. Dependency Injection

Uses `tsyringe` from `@/core/injection`:

```typescript
import { container, injectable, singleton, inject } from '@/core/injection'

@singleton() // App-wide single instance
@injectable() // Can be resolved by DI
export class MyService {
  constructor(
    private dep: OtherService, // Auto-resolved
    @inject('TOKEN') private val: string, // Token-based injection
  ) {}
}

// Usage
const instance = container.resolve(MyService)

// Child containers for scoped instances (per-request, per-chat)
const childContainer = container.createChildContainer()
childContainer.registerInstance(Chat, chatInstance)
```

### 3. Entity & Storable Base Classes

**Storable** - Generic data container ensuring serializability:

```typescript
export class Storable<D extends object> {
  constructor(protected data: IStorableData<D>) {}
}
```

**Entity** - Extends Storable with id, timestamps, validation:

```typescript
export class Entity<D extends IEntityData> extends Storable<D> {
  get id() {
    return this.data.id
  }
  get createdAt() {
    return new Date(this.data.createdAt)
  }

  update(newData: Partial<Omit<D, 'id' | 'createdAt' | 'discardedAt'>>) {
    // Protected fields filtered out
  }

  validate() {
    // Override for custom validation
  }
}
```

**Creating a new Entity:**

```typescript
export interface IMyData extends IEntityData {
  name: string
  status: 'active' | 'inactive'
}

export class MyEntity extends Entity<IMyData> {
  get name() {
    return this.data.name
  }

  activate() {
    this.data.status = 'active'
  }

  override validate() {
    super.validate()
    if (!this.data.name) throw new Error('name required')
  }
}
```

### 4. Validation Decorator System

Validators are decorators that save metadata, queried at runtime:

```typescript
// Available validators
@isString() // String type
@isNumber() // Number type
@isBoolean() // Boolean type
@isDate() // Date type
@isNotEmpty() // Non-empty value
@isPresent() // Not null/undefined
@isOptional() // Marks optional
@min(value) // Minimum number
@max(value) // Maximum number
@maxLength(value) // Maximum characters of a text
@isIn(allowedValues) // Value in set
@isArray(options) // Array with item validators
@isModel() // Nested object validation
@isRecord() // Key-value object
@isSecret() // Text → Secret, never printed (JSON Schema `format: password`)

// Usage
export class CreateUserRequest {
  @isString()
  @isNotEmpty()
  name: string

  @isNumber()
  @isOptional()
  age?: number
}
```

### 5. Repository Pattern

**Interface (feature layer):**

```typescript
export interface ICrudRepository<T> {
  find(id: string): Promise<T | null>
  findOrThrow(id: string): Promise<T>
  create(item: T): Promise<void>
  update(item: T): Promise<void>
  delete(item: T): Promise<void>
}
```

**PostgreSQL Implementation (addon layer):**

```typescript
@singleton()
export class PgMyRepository extends PgCrudRepository<MyEntity> implements IMyRepository {
  constructor(pool: Pool) {
    super(pool, {
      schema: 'myapp',
      table: 'my_entities',
      constructor: MyEntity,
    })
  }

  // Custom queries
  async findByStatus(status: string): Promise<MyEntity[]> {
    const sql = `SELECT ${this.columns} FROM ${this.table} WHERE data->>'status' = $1`
    return await this.query(sql, [status])
  }
}
```

**Storage strategy:** a repository declares where its fields live by the base class it extends — `PgJsonbRepository` (one JSONB blob, framework-managed schema) or `PgColumnsRepository` (a real column per field, schema owned by migrations). Plain `CrudRepository` declares nothing and the active backend picks its default. The declaration is read off the class by `storageOf()` (a `static storage = { engine, strategy }` inherited through the constructor chain) and handed to `adapter.build()`; the memory backend ignores it, which is what keeps `DATABASE_URL`-less runs working whatever the base class.

Every repository the framework itself declares goes through this pattern and lives in the `wabot` schema: `ChatRepository`, `ChatItemRepository` (the store behind `ChatMemory`), `JobRepository`, `CronJobRepository`, `JwtRefreshTokenRepository`, `ApiKeyRepository`, `ConnectedChannelRepository`, `ProviderKeyRepository`, `CallRecordingRepository`, `BehaviorRepository`, `BehaviorVersionRepository`, `BehaviorTestRepository`. Their custom queries ship as `*PgQueries` / `*MemoryQueries` extensions under `addon/*/pg` and `addon/*/in-memory`, which register themselves on import — the runner imports those index modules and never registers a repository implementation by hand.

`@repository({ fields })` is an optional field subset: those fields alone are read and written, everything else in the row is invisible to that repository. The memory backend honours it too, so dev matches production. Two validations guard the pairing — `@dbExtension` refuses an extension whose strategy contradicts the repository's (at import time), and the adapter refuses a repository or extension declaring another engine (at build time).

**Projections** (`@projection` + `Projection`) are the other shape: a read-only object built by its own SQL — a join or an aggregate — with no table, schema or entity to declare. The class body _is_ the database implementation (no `@dbExtension`, no `@query` DSL); the decorator configures only which database answers. Backends that cannot run statements serve it through the `@memExtension` registered for it, matched by method name and resolved through the container, and a projection without one fails at startup. Rows are mapped to classes with validators, coerced to the declared types first — the driver hands back `numeric` and `count(*)` as strings.

## Extending the Framework

### Adding a New Chat Channel

**1. Create Channel Implementation:**

```typescript
// src/addon/chat-controller/mychannel/MyChannel.ts
@injectable()
export class MyChannel implements IChatChannel {
  private callback: ((message: IChannelMessage) => Promise<void>) | null = null

  constructor(private config: MyChannelConfig) {}

  listen(callback: (message: IChannelMessage) => Promise<void>): void {
    this.callback = callback
  }

  connect(): void {
    // Setup connection, on message received:
    // await this.callback({
    //   chatConnection: { id, channelName: MyChannel.name },
    //   message: { text, senderName },
    //   reply: async (msg) => { /* send reply */ }
    // })
  }
}
```

**2. Create Channel Config:**

```typescript
@injectable()
export class MyChannelConfig {
  constructor(public apiKey: string) {}
}
```

**3. Create Channel Decorator:**

```typescript
// src/addon/chat-controller/mychannel/@myChannel.ts
export function myChannel(config: string | IMyChannelConfig) {
  return function (target: object, propertyKey: string | symbol) {
    const store = container.resolve(ControllerMetadataStore)
    store.saveChannelMetadata({
      channelConstructor: MyChannel,
      functionName: propertyKey.toString(),
      controllerConstructor: target.constructor as IConstructor<any>,
      channelConfig: new MyChannelConfig(typeof config === 'string' ? config : config.apiKey),
    })
  }
}
```

**4. Export from index:**

```typescript
// src/addon/chat-controller/mychannel/index.ts
export * from './@myChannel'
export * from './MyChannel'
```

**5. Publish it — root entry or its own subpath** (see "Integrations and dependencies" below): a channel that only needs Node and the framework's own dependencies is re-exported from `src/addon/chat-controller/index.ts`. One that needs a third-party SDK gets its own entry point instead and must never be re-exported from the root.

**6. Let users connect it at run time** (optional): export an `IChannelKind` beside the decorator (`telegramChannel()` in `telegramChannelKind.ts`, `kapsoChannel()` in `kapsoChannelKind.ts`). It only talks to the provider — `verify`, `activate`, `deactivate`, `receive`, `send` — and shares the parsing and sending code with the fixed channel; `ConnectedChannels` stores, seals, routes and keeps the status. The design is in `docs/connected-channels.md`.

### Adding a New LLM Adapter

```typescript
// src/addon/chat-bot/myprovider/MyProviderAdapter.ts
@singleton()
export class MyProviderAdapter implements IChatAdapter {
  constructor(private env: Env) {
    // Initialize API client
  }

  async nextItems(req: IChatAdapterNextItemsReq): Promise<IChatAdapterNextItemsRes> {
    // 1. Transform req.prevItems to provider's message format
    // 2. Transform req.tools to provider's tool schema
    // 3. Call provider API with req.model, req.systemPrompt
    // 4. Parse response into IChatItemData[]
    // 5. Return { nextItems, usage: { inputTokens, outputTokens } }
  }
}
```

To take the keys that users bring (`userKeys`), it uses `req.apiKey` when there is one and declares `readonly acceptsApiKey = true`; without that it is never given one.

An adapter built on a provider SDK is an integration with its own entry point (see "Integrations and dependencies"). To have the runner pick it up from an API key, add it to `DEFAULT_ADAPTER_LOADERS` in `ProjectRunner.ts` with its `sdkPackage`, always through a lazy `import()`.

### Adding a REST Controller

```typescript
@restController('/api/users')
export class UserController {
  constructor(private userService: UserService) {}

  @onGet()
  async list() {
    return await this.userService.findAll()
  }

  @onGet('/:id')
  async getById(req: GetByIdRequest) {
    return await this.userService.findById(req.id)
  }

  @onPost()
  @middleware(AuthMiddleware)
  async create(req: CreateUserRequest) {
    return await this.userService.create(req)
  }

  @onPut('/:id')
  async update(req: UpdateUserRequest) {
    return await this.userService.update(req.id, req)
  }

  @onDelete('/:id')
  async delete(req: DeleteRequest) {
    await this.userService.delete(req.id)
  }
}
```

### Adding Async Commands

```typescript
// Define command (data structure)
@command('send-notification')
export class SendNotificationCommand extends Storable<{
  userId: string
  message: string
}> {}

// Define handler (processor)
@commandHandler(SendNotificationCommand)
export class SendNotificationHandler implements ICommandHandler<SendNotificationCommand> {
  constructor(private notificationService: NotificationService) {}

  async handle(command: SendNotificationCommand) {
    await this.notificationService.send(command.data.userId, command.data.message)
  }
}

// Schedule command
const scheduler = container.resolve(JobScheduler)
await scheduler.schedule(
  new SendNotificationCommand({
    userId: '123',
    message: 'Hello!',
  }),
)
```

### Adding Cron Jobs

```typescript
@cron({
  name: 'daily-cleanup',
  cron: '0 2 * * *', // 2 AM daily
  disabled: false,
})
export class DailyCleanupHandler implements ICronHandler {
  constructor(private cleanupService: CleanupService) {}

  async handle() {
    await this.cleanupService.removeOldData()
  }
}
```

### Tools that users turn on

`@mindset({ optionalTools, optionalAgents })` and `@agent({ optionalTools })` declare what is off until `enabledTools()` returns its name, read from a record of the app. `MindsetOperator.offeredTools()` is what the model is sent (`ChatBot` and `VoiceBot` use it) and `tools()` is everything; `callFunction` refuses what is off. `ToolCatalog` (`src/feature/agent`) lists the options for a form and checks names before they are stored. The shared rules are in `src/feature/tool/optionalTools.ts`. How an app uses it: skill `wabot-user-assistants`.

### Behaviors that users change, with tests

`@mindset({ behavior: { name, values, tests } })` (`src/feature/behavior`) declares what users may change of a mindset that answers calls. `Behaviors` stores each change as a version, and `publish` refuses one whose last `BehaviorTest` did not pass with the current code (`signatureOf`: cases, model, tools). `BehaviorTester` runs the cases: a model plays the caller (`SimulatedCaller`), the realtime session answers by text (`TextCall`), then `checkCalls` and `LlmJudge` decide.

- What a call must have goes in its container (`channelInstances.ts`): `CurrentBehavior`, with the version, and in a test `ToolSimulations`.
- **No real tool runs in a test**: `ToolInvoker` answers from `ToolSimulations` whenever the container has one, before building the tool. Anything new that runs tools must go through `ToolInvoker`.
- `Behavior` keeps a copy of the published version, so that a call reads one record.
- The design is in `docs/managed-voice-agents.md`.

### Adding Mindset Tools (AI Functions)

```typescript
// In your Mindset class, tools are methods with @description
@mindsetModule({ moduleName: 'calendar' })
export class CalendarModule {
  constructor(private calendarService: CalendarService) {}

  @description('Schedule a meeting with a person')
  async scheduleMeeting(args: ScheduleMeetingArgs): Promise<string> {
    const meeting = await this.calendarService.create(args)
    return `Meeting scheduled: ${meeting.id}`
  }
}

// Args class with validation (used by AI to understand parameters)
export class ScheduleMeetingArgs {
  @isString()
  @description('Name of the person to meet')
  personName: string

  @isDate()
  @description('Date and time of the meeting')
  dateTime: Date
}
```

## System Flows

### Chat Message Flow

```
Channel.listen() → IChannelMessage
  → ChatResolver.resolve() → Chat entity
  → ChatBot.sendMessage()
  → ChatMemory.create(humanMessage)
  → ChatBot.processLoop()
  → MindsetOperator.systemPrompt() + tools
  → ChatAdapter.nextItems() → LLM API
  → Process response (text/tool calls)
  → ChatMemory.create(botMessage)
  → channel.reply()
```

### REST Request Flow

```
HTTP Request
  → Express middleware (json, urlencoded)
  → Middleware chain (@middleware decorators)
  → Request validation (via ValidationMetadataStore)
  → Controller method invocation
  → JSON response (200) or error (400/500)
```

### Async Job Flow

```
JobScheduler.schedule(command)
  → Job created in JobRepository
  → JobRunner polls for pending jobs
  → CommandHandler.handle() executed
  → Job marked complete/failed
  → JobWatchdog monitors stuck jobs
```

## Starting Systems

```typescript
// Chat controllers
import { runChatControllers } from '@/feature/chat-controller'
runChatControllers([MyChatController])

// REST controllers
import { runRestControllers } from '@/feature/rest-controller'
runRestControllers([UserController, ProductController])

// Command handlers
import { runCommandHandlers } from '@/feature/async'
runCommandHandlers([SendNotificationHandler])

// Cron handlers
import { runCronHandlers } from '@/feature/async'
runCronHandlers([DailyCleanupHandler])

// MCP servers (expose @tools classes to MCP clients)
import { runMcpServers } from '@/feature/mcp'
runMcpServers([ShopMcpServer]) // Streamable HTTP only (optionally an OAuth 2.1 resource server)
```

## Path Aliases

Defined in `tsconfig.json`:

```typescript
import { ... } from '@/core/injection'    // src/core/injection
import { ... } from '@/feature/chat-bot'  // src/feature/chat-bot
import { ... } from '@'                    // src/index.ts (public API)
```

## Key Interfaces

```typescript
// Chat
IChatMessage: { senderId?, senderName?, text?, images?, object?, metadata? }
IChannelMessage: { chatConnection, message, reply(), injectInstances? }
IChatConnection: { id, channelName }

// LLM
IChatAdapter: { nextItems(req): Promise<{ nextItems, usage }> }
IMindset: { context(), identity(), skills(), limits(), workflow(), llms() }
IMindsetTool: { name, description, parameters[] }

// Async
ICommandHandler<T>: { handle(command: T): Promise<void> }
ICronHandler: { handle(): Promise<void> }

// REST
IMiddleware: { handle(req, res, container): Promise<void> }
```

## Integrations and dependencies

The root entry (`@wabot-dev/framework`) must never load a third-party SDK an app may not use. `package.json` sorts every package into one of these groups:

- **`dependencies`** — what the root entry always loads (`express`, `socket.io`, `jsonwebtoken`, `cron-parser`, `ws`, …) plus the `@types/*` its public declarations reference.
- **required `peerDependencies`** — packages that must be a single copy shared with the app: `tsyringe`, `reflect-metadata` (the DI container), `preact` and friends (hooks), `pg` (the app build leaves it external and resolves it from the app at runtime).
- **optional `peerDependencies`** — each integration's SDK (`grammy`, `@slack/bolt`, `@hubspot/api-client`, `wasenderapi`, `openai`, `@anthropic-ai/sdk`, `@google/genai`, `@openrouter/sdk`) and `@opentelemetry/api`. npm does not install these; the app adds them to its `dependencies`, only if it uses them.
- **app tooling, never a peer** — `typescript`, `esbuild`, `@yucacodes/ts`, `socket.io-client` (socket test harness) and `@types/node` are the app's own devDependencies. Declaring one as a peer backfires: in the app it becomes `devOptional` (a devDependency that is also an optional peer of a production dependency) and `npm ci --omit=dev` keeps it in production installs. The framework code reaches them only lazily, except dev-only entries such as `./ui/css-loader`.

Every peer and every piece of app tooling is also a `devDependency` here, so this repo builds and tests with everything installed.

**Integration entry points.** An addon that needs an SDK is published as its own subpath (`@wabot-dev/framework/telegram`, `/slack`, `/hubspot`, `/wasender`, `/openai`, `/anthropic`, `/google`, `/openrouter`, `/deepseek`, `/xai`) and is never re-exported from `src/index.ts`. The browser half of the web voice channel follows the same steps without an SDK: `/voice-client` loads nothing else, so any frontend can use it. Adding one touches:

1. `package.json` — the `exports` subpath (`types` → `./dist/src/<name>.d.ts`, `import` → the addon's `index.js`), the SDK as an optional peer (`peerDependenciesMeta`) and as a devDependency.
2. `rollup.config.ts` — `integrationEntries`.
3. `src/entryPoints.unit.test.ts` — `INTEGRATION_SDKS`, the SDKs that subpath is allowed to load.

Framework code outside the integration reaches an SDK only through lazy `import()` (the runner's default LLM adapters, `@opentelemetry/api`), and treats a missing package as "not installed" (`isMissingPackageError`). `src/entryPoints.unit.test.ts` enforces all of this on the code `tsc` emits (decorator metadata included): no public entry statically loads an optional peer other than its own, and every package an entry can load is declared.

**Rollup externals** are every package declared in `package.json` (dependencies, peers and devDependencies): nothing third-party is inlined into `dist/`. A new runtime import must be a dependency, a peer or app tooling (`APP_TOOLING` in the test above, which fails otherwise).

**App build.** `dist/build/build.js` bundles everything except `pg`. An optional peer the framework reaches but the app did not install becomes a stub that throws `ERR_MODULE_NOT_FOUND` when loaded (`missingOptionalPeersPlugin`), so the build succeeds and the lazy loader reports which package to install.

## Testing System (`@wabot-dev/framework/testing`)

The framework ships a runner-agnostic testing module at `src/testing/` (subpath export `./testing`, second rollup/tsup entry). Nothing under `src/testing/` may import `node:test`, `node:assert` or `node:child_process` — it ships to `dist/`.

**Chatbots (deterministic, no API keys):**

```typescript
import { createChatBotHarness } from '@wabot-dev/framework/testing'

const harness = createChatBotHarness({
  mindset: EliaMindset,
  register: [[MyService, fakeService]], // DI overrides for module deps
  authInfo: { userId: 'u1' }, // assigned to container-scoped Auth
})
harness.adapter.callTool('saveEvent', { title: 'X' }).reply('done') // script the LLM
const turn = await harness.send('hola') // real ChatBot loop, real tool execution + validation
// turn.replies / turn.toolCalls / harness.history()
await harness.callTool('saveEvent', {}) // run ONE tool directly (returns the LLM-visible string)
await harness.systemPrompt()
await harness.offeredTools() // what the model is sent; harness.tools() adds the optional ones that are off
```

- `MockChatAdapter` — scriptable IChatAdapter (`reply`/`callTool`/`enqueue(fn)`), records `requests`. Throws if the queue is empty (a `callTool` turn triggers another adapter call).
- `createChatControllerHarness({ controller })` — drives a `@chatController` method end-to-end via the production `prepareChatContainer` (exported from `runChatControllers.ts`); `harness.invoke('onCmdMessage', 'hola')`.
- `createConnectedChannelsHarness({ controller })` — users connecting channels to a `@connectable`, with real validation, sealing and turns and no provider: `harness.channels.connect(...)`, `harness.receive(channel, 'hola')`, `harness.refuse(reason)`.
- `createBehaviorTestHarness({ mindset, engine?, adapter? })` — the tests of a `@mindset({ behavior })`: `harness.assertPasses({ values, tools })` with the real models, or without any model for the code of the page (`harness.behaviors`, `harness.fail(case)`, `harness.publish(...)`).
- `TestChatMemory`/`TestChatRepository` — pure in-RAM (the `in-memory` addon persists to `.wabot/`, don't use it in tests).
- Fixtures: `humanMessage`, `imageMessage`, `documentMessage`, `humanItem`, `botItem`, `testImageBase64Url` (embedded receipt photo, total 11.570), `testPdfBase64Url`.

**Evals with real LLMs:** `new LlmJudge({ adapter, models }).evaluate({ transcript, criteria })` → `{ pass, reasoning }` (or `.assert(...)`). Verdict extracted via a forced `submitVerdict` tool call, provider-agnostic.

**Adapter conformance:** `chatAdapterConformanceCases({ adapter, model })` returns `{ name, run }[]` (runner-agnostic). `testChatAdapter` in `src/feature/chat-bot/` is the node:test wrapper used by the adapter integration tests.

**Rest of the framework:**

- `createRestHarness({ controllers, jwt: true, register })` — mounts `@restController`s on an ephemeral port via `registerRestControllers` (the no-listen split of `runRestControllers`); `api.request('POST', '/api/items', { body })`, `api.as(authInfo)` signs real JWTs for `@jwtGuard` (`api.as(authInfo, { cookie, audience })` sends them in a session cookie instead of the header and stamps the `aud` claim), `TestApiKeyRepository` (register as `ApiKeyRepository`) backs `@apiKeyGuard`. Call `api.close()` when done.
- `createAsyncHarness()` — `execute(CommandCtor, data)` validates and runs the `@commandHandler` inline; `runCron(CronCtor)` runs a `@cronHandler` once. No PG, no workers.
- `useMemoryRepositories()` — backs every `@repository` with `MemoryRepositoryAdapter` (`persist: false`). Call before resolving repositories (runtimes cache on first use).
- Validation: `validateFixture` / `assertValid` / `assertInvalid(Ctor, data, { path })` with flattened issue paths.
- Helpers: `waitUntil`, `wait`, `isValidCronSequence` (also re-exported by `testAsyncHelpers.ts`).

## Runtime Compatibility

The built framework (`dist/`) must run under both **Node.js** and **Bun**. The framework itself does not ship Bun tooling — compatibility is a code-level requirement, so consumer apps can pick either runtime.

**Rules for any code reachable from `src/index.ts`:**

- **Use the `node:` prefix for all Node builtin imports.** Examples: `import { readFile } from 'node:fs'`, `import { AsyncLocalStorage } from 'node:async_hooks'`, `import { Server } from 'node:http'`. Never use bare `'fs'`, `'path'`, `'http'`, `'crypto'`, `'async_hooks'`, `'readline'`, etc.
- **Do not use the `NodeJS.*` type namespace.** Prefer portable types: `ReturnType<typeof setTimeout>` instead of `NodeJS.Timeout`, `ReturnType<typeof setInterval>` instead of `NodeJS.Timer`. Avoids implicit dependency on `@types/node` global namespace augmentation.
- **Do not use Node-only APIs that lack a Bun equivalent.** Avoid `node:cluster`, `node:v8`, `node:inspector`, `node:trace_events`, `node:domain`, native `.node` addons, and `pg-native`. The Node APIs used today (`node:crypto`, `node:async_hooks`, `node:http`, `node:fs`, `node:path`, `node:readline`, `Buffer`, `process.env/cwd/exit/hrtime/stdin/stdout`, `setTimeout`/`setInterval`) are all supported by Bun's Node compat layer.
- **Test-only imports (`node:test`, `node:assert`, `node:child_process`) are allowed only in files that are NOT exported from `src/index.ts` or `src/testing/index.ts`** (e.g. `*.test.ts`, `__tests__/`, `testAsync.ts`, `testChatAdapter.ts`, `testAsyncHelpers.ts`, `pg-async-test-*.ts`). These must never reach `dist/` — note that `src/testing/` DOES ship to dist, so it must stay free of them.

**Decorator stack note:** the framework relies on `tsyringe` + `reflect-metadata` with `experimentalDecorators` and `emitDecoratorMetadata`. Metadata is emitted at build time by `tsc` (see below), so consumers running Bun only need `reflect-metadata` imported at app entry — same as Node.

**TypeScript 7 toolchain:** TypeScript 7 (the native compiler) ships `tsc` but no JavaScript compiler API, so nothing here imports `typescript` at runtime:

- `rollup.config.ts` emits the sources once with `tsc --noCheck --importHelpers` (its `tsc-emit` plugin) and Rollup bundles that output; `@rollup/plugin-typescript` cannot run on TypeScript 7. Node ≥ 22.18 loads the `.ts` config natively, hence `.nvmrc` 22.22.
- `rollup-plugin-dts` still needs the TypeScript 6 API, which it takes from the `@typescript/typescript6` dev dependency.
- `npm run types:check` runs `node_modules/typescript/bin/tsc` by path: `@typescript/typescript6` installs an aliased TypeScript 6 (`@typescript/old`) whose `tsc` bin wins the `node_modules/.bin/tsc` link ([npm/cli#9868](https://github.com/npm/cli/issues/9868)), so a bare `tsc` runs TypeScript 6 in this repo.
- `src/build/build.ts` (the app build, shipped as `dist/build/build.js`) runs the app's own `tsc` through `node:child_process` for the decorator metadata pass. It is a CLI, not library code reachable from `src/index.ts`.
- The dev/test loader `@yucacodes/ts` ≥ 0.2 detects TypeScript 7 and emits the project with `tsc --noCheck` into `node_modules/.cache/yts`, shared by every `node --test` worker.

## Documentation

The agent skills in `skills/` are the only documentation of the framework — there is no docs site. They ship in the package and apps install them with `wabot-skills sync` (`bin/skills.mjs`; a skill renamed or split is listed in `RETIRED_SKILLS` so the sync removes the old copy). Any change to a public API, an import path or a dependency the app must install updates the skill that covers it, in the same change.

- Repository: https://github.com/wabot-dev/wabot-ts
