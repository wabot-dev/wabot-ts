---
name: wabot-rest
description: Use when exposing HTTP endpoints from a Wabot app. Covers @restController, @onGet / @onPost / @onPut / @onDelete, @middleware and IMiddleware (per endpoint or on the whole class), @rateLimit (fixed-window, 429 + rate-limit headers), the EXPRESS_REQ / EXPRESS_RES tokens, the RestRequest base for raw-request access, and RestHarness for tests. Argument validation is shared with wabot-validation. For Socket.IO namespaces see wabot-socket.
---

# REST controllers

Wabot's HTTP layer sits on top of Express. You write controllers; the framework boots the server (default `PORT=3000`). Socket.IO namespaces are a separate layer with their own skill (`wabot-socket`); a project can use either one, or both on the same server.

## REST controller

```typescript
import {
  injectable,
  isDate,
  isNotEmpty,
  isNumber,
  isString,
  Mapper,
  middleware,
  onGet,
  onPost,
  restController,
} from '@wabot-dev/framework'

class CreateOrderRequest {
  @isString() @isNotEmpty() productId!: string
  @isNumber() quantity!: number
}

class OrderIdRequest {
  @isString() id!: string
}

/** What clients see of an order. */
class OrderDto {
  @isString() id!: string
  @isString() status!: string
  @isNumber() total!: number
  @isDate() createdAt!: Date
}

@injectable()
export class AuditMiddleware implements IMiddleware {
  async handle(req, res, container) {
    // record, throw CustomError to short-circuit
  }
}

@restController('/orders')
export class OrdersController {
  constructor(
    private orders: OrderService,
    private mapper: Mapper,
  ) {}

  @onGet('/:id')
  async getOne(req: OrderIdRequest) {
    const order = await this.orders.findOrThrow(req.id)
    return this.mapper.map(order, OrderDto)
  }

  @onPost()
  @middleware(AuditMiddleware)
  async create(req: CreateOrderRequest) {
    const order = await this.orders.create(req)
    return this.mapper.map(order, OrderDto)
  }
}
```

Path resolution: `restController('/orders')` + `onPost()` → `POST /orders`. `onGet('/:id')` → `GET /orders/:id`. Either decorator accepts a `string` path or `{ path, disableJsonParser?, disableUrlEncodedParser? }`.

Argument binding:

- 0 parameters → no binding.
- 1 parameter typed as a validator class → framework merges `req.body`, `req.query`, `req.params` and runs `validateAndTransform` against the class. Validation errors produce HTTP 400.
- 1 parameter typed as `IncomingMessage` (Node's `http` type) → raw request injected.
- 1 parameter that extends `RestRequest` → the full Express `Request` is passed (no merge). Use this for streaming or multipart.

`@restController` applies `@injectable()`. Endpoint methods may be `async`; the return value is `res.status(200).json(value ?? null)`. To control status or headers, inject the response via `@inject(EXPRESS_RES)` or throw a `CustomError({ httpCode, message, info? })`. In production only a 4xx shows its message to the client; a 5xx or any other exception answers `Internal error` (plus its `humanMessage`), and the stack never goes out (see `CustomError` in `wabot-ops`).

**Responses are DTOs.** The framework sends what the method returns as is — it maps nothing. An entity would go out as `{ "data": { … } }` with every internal field (owner ids, flags, `discardedAt`). Map it with `Mapper` (see `wabot-validation`) to a class that declares what clients may see: `mapper.map(order, OrderDto)` copies the entity's data **and its getters** (so a DTO can expose computed values), turns dates into epoch ms for the validators, keeps only the DTO's fields and throws a 500 if the shape does not match. Lists map item by item: `orders.map((o) => this.mapper.map(o, OrderDto))`.

### Middleware

```typescript
import { IMiddleware, injectable, middleware } from '@wabot-dev/framework'

@injectable()
export class RequireApiVersion implements IMiddleware {
  async handle(req, res, container) {
    if (req.header('x-api-version') !== '2')
      throw new CustomError({ httpCode: 400, message: 'Unsupported API version' })
  }
}

@restController('/api')
class ApiController {
  @onGet('/me')
  @middleware(RequireApiVersion)
  async me() {
    /* ... */
  }
}
```

Multiple `@middleware(X)` decorations run in declaration order. Middlewares are resolved out of the request's child container, so per-request injectables (e.g. `Auth`) work.

`@middleware`, `@jwtGuard`, `@apiKeyGuard` and `@rateLimit` also go **on the class**: there they run for every endpoint of the controller, before the method-level ones.

```typescript
@restController('/admin')
@jwtGuard({ audience: 'admin' }) // every endpoint below
class AdminController {
  @onGet('/users')
  async users() {
    /* ... */
  }

  @onPost('/purge')
  @rateLimit({ limit: 1, windowSeconds: 60 }) // runs after the class guard
  async purge() {
    /* ... */
  }
}
```

### Rate limiting

For rate limiting, use the built-in `@rateLimit` rather than a hand-rolled middleware. It counts each request per client address in a fixed window (in-memory or Postgres, chosen by `DATABASE_URL`), sets `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `Retry-After`, and throws HTTP 429 when the limit is exceeded. Behind a load balancer or tunnel, set `WABOT_TRUST_PROXY` (see `wabot-ops`), or every client shares the proxy's address and one limit:

```typescript
import { onPost, rateLimit, restController } from '@wabot-dev/framework'

@restController('/api')
class ApiController {
  @onPost('/messages')
  @rateLimit({ limit: 20, windowSeconds: 60 }) // default key: per-route-per-IP
  async send(req: SendRequest) {
    /* ... */
  }
}
```

Pass `key: (req) => ...` to bucket per user / API key instead of per IP. For non-HTTP paths (e.g. per-user LLM limits) resolve the `RateLimiter` utility directly — see `wabot-ops`.

This is app-level fairness / cost control, not a DoS shield — reject volumetric floods at the edge (nginx / gateway / CDN).

### Inheritance

Endpoint and middleware metadata is inherited. A subclass automatically picks up parent endpoints; the subclass's `@restController(path)` becomes the base path. Child endpoints override parents on a per-method-name basis.

### Tokens

```typescript
import { container, EXPRESS_REQ, EXPRESS_RES, inject, injectable } from '@wabot-dev/framework'
import type { Request, Response } from 'express'

@injectable()
class CookieReader {
  constructor(
    @inject(EXPRESS_REQ) private req: Request,
    @inject(EXPRESS_RES) private res: Response,
  ) {}
}
```

These tokens live in the per-request child container only — never resolve them from the root.

## Boot

The REST layer boots automatically when the project runner finds at least one `@restController`. Manually: `runRestControllers([...])`.

It runs on the shared Express + HTTP server (`ExpressProvider` / `HttpServerProvider`, singletons), the same one Socket.IO namespaces and UI controllers attach to. Set `PORT` in `.env` to change the listen port.

## Rules

- Always type the endpoint parameter — the framework relies on `design:paramtypes` reflection to bind it.
- REST endpoints can have 0 or 1 parameter. More than one throws at boot.
- Don't disable JSON parsing globally — disable per-endpoint via `@onPost({ path, disableJsonParser: true })` when you need raw bytes.
- For auth, prefer `@jwtGuard()` / `@apiKeyGuard()` (see `wabot-auth`) over hand-rolled middleware.
- Return DTOs mapped with `Mapper`, never entities: an entity exposes its whole stored data.

## Testing

`createRestHarness({ controllers, jwt?, register? })` from `@wabot-dev/framework/testing` mounts `@restController` classes on a private ephemeral-port server and exercises the real pipeline (parsers, middlewares/guards, validation, error mapping). `harness.request(...)` returns `{ status, body, headers }`; `harness.as(authInfo)` sends signed Bearer tokens through the real `@jwtGuard`, and `harness.as(authInfo, { cookie, audience })` sends them in a session cookie with an `aud` claim. See the `wabot-testing` skill.
