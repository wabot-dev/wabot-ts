---
name: wabot-ops
description: Use when reaching for cross-cutting utilities in a Wabot app — structured logging (pretty/JSON + correlation ids), OpenTelemetry tracing & metrics, process lifecycle (graceful shutdown, crash handlers, readiness probes), running behind a proxy or load balancer (WABOT_TRUST_PROXY, client IPs), distributed/in-process locking, idempotency / webhook deduplication, rate limiting, custom errors with HTTP codes, password hashing, keeping credentials sealed (Secrets, Secret, WABOT_SECRETS_KEY rotation, signed links), or secure random generators. Covers Logger (6 levels via debug + optional IErrorMonitor), graceful shutdown + ShutdownManager.isShuttingDown, setupCrashHandlers (setupErrorHandlers deprecated), Locker / ILockKey / ILockerKey, Idempotency (alreadyProcessed / runOnce), RateLimiter (fixed-window) and the @rateLimit REST decorator — all with in-memory + PG implementations selected by DATABASE_URL — plus CustomError, Password (scrypt-based), and Random.
---

# Operations utilities

## Logger

```typescript
import { Logger } from '@wabot-dev/framework'

const log = new Logger('myapp:orders')

log.trace('http request', { method: 'GET', path: '/orders' })
log.debug('reconciling', { batchId })
log.info('orders worker started', { workers: 4 })
log.warn('retrying', err)
log.error('charge failed', err, { orderId })
log.fatal('out of memory', err)
```

Each level publishes to a `<name>:<level>` namespace. **Format is chosen automatically**: human-readable in a TTY (via the `debug` package), structured **JSON to stdout** when stdout is not a TTY (containers / prod). Override with `WABOT_LOG_FORMAT=pretty|json` or `Logger.configure({ format })`.

**Filtering (dev)** is the usual `debug` namespaces:

```
DEBUG=wabot:*:error,wabot:*:warn,wabot:*:info
DEBUG=myapp:orders:*
```

**Filtering (prod / JSON)** additionally honors a global floor — `WABOT_LOG_LEVEL=info` emits everything at that level or above without listing namespaces (combine with `DEBUG` to also include specific namespaces).

`fatal` is never filtered, in either format: the process is about to stop, and it always says why, whatever `DEBUG` lists.

Severity levels and intent (matches the framework's own usage):

| Level   | Use for                                                            |
| ------- | ------------------------------------------------------------------ |
| `trace` | Per-request / per-message firehose                                 |
| `debug` | Developer-facing flow detail                                       |
| `info`  | Lifecycle events worth keeping                                     |
| `warn`  | Recoverable anomaly, handled gracefully                            |
| `error` | Operation failed; include the `Error` object                       |
| `fatal` | Process cannot continue (uncaught exception / unhandled rejection) |

Always pass the `Error` instance as one of the args — the logger serializes it (into `err` in JSON). String args form the `message`; object args become structured fields; the monitor (see below) receives the same.

### Correlation context

Every log line carries the fields of the active **log context** (an `AsyncLocalStorage` scope), so logs across a request/turn share a `requestId` — in JSON as fields, in pretty as a `[requestId=… chatId=…]` suffix. The framework opens a context automatically at each entry point (REST request, inbound chat message, job execution). Add your own scope or enrich the current one:

```typescript
import { runWithLogContext, addLogContext } from '@wabot-dev/framework'

await runWithLogContext({ userId }, async () => {
  addLogContext({ orderId }) // merge into the current scope after you learn it
  log.info('processing order') // JSON line includes requestId, userId, orderId
})
```

A `requestId` is generated when not provided. When OpenTelemetry is active (below), logs also carry the active `traceId` / `spanId`, so logs and traces line up.

### Tracing & metrics (OpenTelemetry)

OpenTelemetry is **optional**. Install `@opentelemetry/api` (a peer dependency) plus an SDK and the framework emits traces and metrics; without it every telemetry call is a zero-overhead no-op. Enable it in your app entry (`_run_.ts`) **before** `run()`:

```typescript
import { NodeSDK } from '@opentelemetry/sdk-node'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'

new NodeSDK({ traceExporter: new OTLPTraceExporter() }).start() // then run(config)
```

The framework instruments the boundaries out of the box:

- **Spans**: `http.request`, `chat.turn` (parent of the LLM/tool spans in a turn), `llm.completion` (with provider/model/token attributes), `tool.call`, `job`.
- **Metrics**: `wabot.llm.calls` / `input_tokens` / `output_tokens` / `cost_usd` / `latency_ms`, `wabot.chat.messages`, `wabot.tool.calls`, `wabot.jobs.executed` / `failed`.

Add your own from anywhere:

```typescript
import { withSpan, addCount, recordValue, setSpanAttributes } from '@wabot-dev/framework'

await withSpan('sync-orders', { source }, async () => {
  setSpanAttributes({ count })
  addCount('orders.synced', count, { source })
  recordValue('orders.sync_ms', elapsed)
})
```

### Optional error monitor

`Logger.setMonitor(monitor)` attaches an `IErrorMonitor` that receives `warn` / `error` / `fatal` events. Use this to plug Sentry / Datadog / etc.:

```typescript
import { Logger, IErrorMonitor, IErrorMonitorContext } from '@wabot-dev/framework'

const monitor: IErrorMonitor = {
  captureError(err, ctx) {
    /* Sentry.captureException(err, { extra: ctx }) */
  },
  captureMessage(msg, ctx) {
    /* ... */
  },
}

Logger.setMonitor(monitor)
```

## Process lifecycle & readiness

The project runner installs process lifecycle handling automatically — you don't wire any of it:

- **Graceful shutdown** — `SIGTERM` / `SIGINT` disconnect chat channels, stop the job/cron pollers, let the messages being answered, the running jobs and the open HTTP requests finish, then close the DB pool. Bounded by `WABOT_SHUTDOWN_TIMEOUT_SECONDS` (30 in production, 3 outside it); a second signal forces an immediate exit, and the timeout log names the tasks still running.
- **Connection drain** — `server.close()` waits for the last socket, so one streaming response (SSE, a hanging fetch) would hold shutdown open for the whole deadline. Anything still connected after `WABOT_HTTP_DRAIN_TIMEOUT_SECONDS` (10 in production, 0.5 outside it) is cut. It is a deadline, not a delay: with nothing connected, close is immediate.
- **Crash handlers** — `uncaughtException` / `unhandledRejection` are logged (and reported to the monitor, with a short flush window), then the process exits non-zero. The state is assumed corrupt, so it does **not** drain.

`setupCrashHandlers({ exitOnUncaughtException, exitOnUnhandledRejection })` installs the crash handlers manually if you run without the project runner. (`setupErrorHandlers` is a deprecated alias.)

### Readiness probe

The framework ships **no** `/health` endpoint on purpose — not every app has a web server, and the probe's transport (HTTP path, port, auth) is a deployment concern. It exposes `ShutdownManager.isShuttingDown` so you can build one where it fits your app.

For a zero-downtime rolling deploy, readiness must fail **before** the drain, so the load balancer stops routing new traffic while in-flight work finishes:

```typescript
import { CustomError, ShutdownManager } from '@wabot-dev/framework'
import { Pool } from 'pg'
// @restController / @onGet come from the framework — see the wabot-rest skill

@restController('/health')
export class HealthController {
  constructor(
    private shutdown: ShutdownManager,
    private pool: Pool, // injected when DATABASE_URL is set
  ) {}

  @onGet('/ready')
  async ready() {
    if (this.shutdown.isShuttingDown) {
      // Draining: stop receiving new traffic. A returned value would be 200;
      // a thrown CustomError maps to its httpCode.
      throw new CustomError({ httpCode: 503, code: 'SHUTTING_DOWN', message: 'draining' })
    }
    await this.pool.query('SELECT 1') // real DB liveness; a failure throws → 500
    return { status: 'ok' }
  }
}
```

Point your orchestrator's **readiness** probe at `/ready`; a **liveness** probe can be simpler (process up = 200). What "ready" means beyond shutdown + DB is app-specific — add your own checks (LLM provider reachable, channels connected) as needed.

## Behind a proxy — `WABOT_TRUST_PROXY`

Behind a load balancer, reverse proxy or tunnel (ngrok, Cloudflare), every connection comes from the proxy. Set `WABOT_TRUST_PROXY` so `req.ip` is the client's (from `X-Forwarded-For`) and `req.protocol` is the one the client used. Without it, everything keyed by client address — `@rateLimit`, the MCP Teams sign-in limits — puts every client in the proxy's bucket, and one busy client blocks everyone.

```bash
WABOT_TRUST_PROXY=1                 # one proxy in front (the usual case); 2 for CDN + load balancer
WABOT_TRUST_PROXY=loopback          # or the proxies' addresses / subnets, comma separated
```

It is Express's `trust proxy`: a hop count, addresses or subnets (`loopback`, `uniquelocal`, `10.0.0.0/8`), or `true`. Prefer a count or addresses: with `true` every hop is trusted, so if anything can reach the app directly, a client can claim any address in `X-Forwarded-For`. Unset, the app uses the connection's address, which is right only without a proxy.

### The public address — `WABOT_PUBLIC_URL`

Links the app hands out (upload links, `Uploads` in `wabot-mcp`; web call links, `WebVoiceCalls` in `wabot-voice`) need the address people reach, not the one the process listens on. Set `WABOT_PUBLIC_URL=https://app.example.com` (the ngrok URL in development). Without it the framework uses `MCP_TEAMS_URL`, else `http://localhost:<PORT>`. Read it in your own code with `publicUrl()`.

### Files of messages — `WABOT_PRIVATE_FILE_HOSTS`

A voice note to transcribe, and the images and documents for Gemini, are downloaded by the app from their `publicUrl`. A client of `@socket` can write any address there, so those of a private network are refused, except the app itself. If your files are in a server of yours without a public address, name it: `WABOT_PRIVATE_FILE_HOSTS=minio,files.internal`.

## `CustomError`

```typescript
import { CustomError } from '@wabot-dev/framework'

throw new CustomError({
  message: 'Order not found',
  humanMessage: 'No encontramos esa orden.',
  code: 'ORDER_NOT_FOUND',
  httpCode: 404,
  info: { orderId },
})
```

REST, UI and Socket controllers translate thrown `CustomError`s into the right HTTP status / socket ack `{ error }`. `code` is meant for machine consumers; `humanMessage` is what you show users.

What the client sees depends on the status. The rule is the same for HTTP and socket clients, and for the model that called a tool (MCP or mindset):

- **4xx** (bad input, not found, no permission, a business rule): the client gets `message`, `code`, `humanMessage` and `info`, so it can fix the request. Write them for whoever calls: for a tool, the model reads `message` to correct its call and `humanMessage` is what it can tell the person.
- **Anything else** (a 5xx `CustomError`, or any other exception: a driver error, a bug, a plain `Error`): the client gets only `{ message: 'Internal error' }` with the status, plus the `humanMessage` if the error has one. It never gets the message, the `info` or the stack. The log keeps everything (`wabot:*:error`). An error page from a `@view` shows the `humanMessage`, or `Internal error`.

HTTP and socket clients get the whole error outside production, stack included, to debug from the browser; with `NODE_ENV=production` they get the rule above. **The model always gets the rule above**, in development too: what it reads is part of how the app behaves, so it must not change between development and production.

So an error the client or the model must act on is a **4xx `CustomError`**, never a plain `Error`: a plain `throw new Error('An active workflow cannot change')` from a tool reaches the model as `Internal error`. `humanMessage` is the one text that always crosses, so never put internal detail in it.

## `Locker`

`Locker.withKey(key)` returns an `ILockKey` you run code under. Two implementations are selected by the runner:

- `InMemoryLocker` — single-process locks.
- `PgLocker` — `pg_advisory_lock`-based locks, safe across processes.

```typescript
import { container, Locker, type ILockerKey } from '@wabot-dev/framework'

const locker = container.resolve(Locker)

// Any string or number
await locker.withKey('checkout:order-1').run(async () => {
  // critical section; waits for the lock
})

// tryRun returns undefined if the lock is held instead of waiting
const result = await locker.withKey('checkout:order-1').tryRun(async () => {
  return await charge()
})

// Anything implementing ILockerKey works — Entities do (their id is the key)
await locker.withKey(orderEntity).run(async () => { ... })
```

`ILockerKey { lockerKey(): string | number }` — implement on a domain type if you want to pass it directly.

## `Idempotency`

Deduplicate repeated events — chiefly webhook deliveries a provider retries. Like `Locker`, the runner selects an in-memory implementation or a Postgres one (atomic, safe across instances) from `DATABASE_URL`.

```typescript
import { container, Idempotency } from '@wabot-dev/framework'

const idempotency = container.resolve(Idempotency)

// true if `key` was already seen within the TTL (a duplicate to skip); records it on first sight
if (await idempotency.alreadyProcessed(`order-webhook:${eventId}`, 3600)) return

// or run something only once per key; the key is released if fn throws so a retry reprocesses
await idempotency.runOnce(`order-webhook:${eventId}`, 3600, async () => {
  await processOrder(eventId)
})
```

**Inbound chat dedup is automatic.** When a chat channel tags a delivery with `idempotencyKey` (a provider message id), `runChatControllers` skips duplicates within `WABOT_IDEMPOTENCY_TTL_SECONDS` (default 3600) — so webhook retries don't re-run the whole turn (or double-bill LLM calls). The WhatsApp Cloud API channel sets it from the message id; a custom channel sets `idempotencyKey` on the `IChannelMessage` it emits.

## `RateLimiter`

Fixed-window rate limiting — in-memory or Postgres (atomic per-window bucket, shared across instances), selected by `DATABASE_URL`.

```typescript
import { container, CustomError, RateLimiter } from '@wabot-dev/framework'

const limiter = container.resolve(RateLimiter)
const { allowed, remaining, resetAt } = await limiter.hit(`llm:${userId}`, {
  limit: 30,
  windowSeconds: 60,
})
if (!allowed) throw new CustomError({ httpCode: 429, message: 'Slow down' })
```

Use this to protect chat/LLM paths per user (key by user, not address). For REST endpoints prefer the `@rateLimit` decorator (sets `X-RateLimit-*` / `Retry-After` and throws 429) — see the `wabot-rest` skill.

This is app-level fairness / cost control, **not a DoS shield** — reject volumetric floods at the edge (nginx / gateway / CDN). The Postgres backend short-circuits in-process once a key is over its limit (no DB round-trip per rejected request) and stores counters in an UNLOGGED table, since rate-limit state is disposable.

## `Password`

```typescript
import { Password } from '@wabot-dev/framework'

const hash = Password.hash({ password: input })

const ok = Password.isValid({ password: candidate, hash })

const tempPassword = Password.generate(16)
```

`scrypt` with a random salt; defaults `saltLength: 16`, `keyLength: 64`. The hash format is `<salt>:<key>` (both hex).

## `Secrets` and `Secret` — credentials the app keeps

A password, API key or token the app must use later (a customer's SMTP password, a third-party key per tenant) is stored **sealed**, never in plain text. A password people sign in with is hashed with `Password` instead: it is checked, never read back.

```typescript
import { Secret, Secrets } from '@wabot-dev/framework'

@singleton()
export class SenderService {
  constructor(
    private secrets: Secrets,
    private senders: SenderRepository,
  ) {}

  async connect(id: string, password: string) {
    this.secrets.assertReady() // 503 with a message for people when there is no key
    const sender = await this.senders.findOrThrow(id)
    sender.setSealedPassword(this.secrets.seal(password, { context: `sender:${id}` }))
    await this.senders.update(sender)
  }

  async passwordOf(sender: Sender): Promise<Secret> {
    return this.secrets.open(sender.sealedPassword, { context: `sender:${sender.id}` })
  }
}

const password = await service.passwordOf(sender)
await transport.login(sender.user, password.reveal()) // the one place that uses it
```

- **The key**: `WABOT_SECRETS_KEY`, 32 bytes in base64 (`openssl rand -base64 32`). Whoever reads the database without it gets nothing usable. Without it `seal`/`open` throw a 503 whose `humanMessage` tells the admin what to set; `secrets.ready` says whether it is there.
- **AES-256-GCM**: a changed value never opens. `context` binds a value to where it lives: the same context must be given to `open`, so a sealed value copied to another row does not open.
- **When it does not open**: `open` throws `SecretNotOpenedError` (500) with a `code`: `SECRET_NOT_SEALED` (not a sealed value, e.g. one from an older format), `SECRET_KEY_UNKNOWN` (its key is no longer configured) or `SECRET_CHANGED` (altered, or another context). Only whoever gave the value can give it again, so catch it where the credential is used and ask for it again — e.g. mark the connection as needing to be reconnected — instead of letting a 500 reach the person.
- **Rotation**: the new key goes in `WABOT_SECRETS_KEY` and the old one in `WABOT_SECRETS_KEYS` (comma-separated, opening only). Each sealed value says which key sealed it; `secrets.isStale(sealed)` tells, `secrets.reseal(sealed, { context })` moves it to the new key. Once nothing old is left, drop the old key.
- **`Secret`**: `open` returns one. Logs, JSON (audit, responses, entity data) and `console.log` show `[secret]`; `reveal()` gives the value. `equals(other)` compares in constant time. Store the sealed string in entities, never a `Secret`: its JSON is `[secret]`.
- **Signed links**: `secrets.sign(purpose, value)` / `secrets.verify(purpose, value, signature)` — a short HMAC for links that act without a session (unsubscribe, confirm). Any configured key verifies, so rotation does not break links already sent.

## `Random`

```typescript
import { Random } from '@wabot-dev/framework'

Random.integer({ min: 0, max: 99 }) // uniform
Random.slug('Hola Mundo', { randomLength: 6 }) // "hola-mundo-x9k2qr"
Random.alphaNumeric(32)
Random.alphaNumericLowerCase(32)
Random.numberCode(6) // 6-digit OTP
```

All generators use `crypto.randomBytes` and reject biased ranges — safe to use for tokens, OTPs, and slugs.

## Rules

- Pass `Error` objects to `log.error/log.fatal`, not stringified messages. The monitor pipeline expects the real Error.
- Use `CustomError` for any error that crosses a controller boundary so HTTP/socket clients get a sensible status.
- Don't roll your own password hashing — use `Password.hash` / `Password.isValid`.
- Never store a credential the app uses later in plain text — `Secrets.seal` it, and pass it around as a `Secret`.
- Don't use `Math.random()` for IDs, tokens, OTPs, or anything user-facing. Use `Random`.
- Lock keys should encode the _resource_ being protected. Prefer entities (via `ILockerKey`) over loose strings to prevent typos.
