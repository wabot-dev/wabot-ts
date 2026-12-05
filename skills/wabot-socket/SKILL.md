---
name: wabot-socket
description: Use when exposing Socket.IO namespaces with custom realtime events from a Wabot app. Covers @socketController, @onSocketEvent (DTO validation, ack replies, the connection event), @handshakeMiddlewares and IHandshakeMiddleware, and SocketHarness for tests. Not for chat transport over sockets — the @socket chat channel lives in wabot-chat. For HTTP endpoints see wabot-rest.
---

# Socket controllers

Wabot's realtime layer sits on top of Socket.IO. You write controllers that handle events on a namespace; the framework boots the server (default `PORT=3000`). HTTP endpoints are a separate layer with their own skill (`wabot-rest`); a project can use either one, or both on the same server.

A socket controller is for your own events (`join`, `move`, `typing`, …). To talk to a chatbot over Socket.IO, use the `@socket({ namespace })` chat channel instead — it is a chat transport, configured on a `@chatController` (see `wabot-chat`).

## Controller

```typescript
import {
  handshakeMiddlewares,
  IHandshakeMiddleware,
  injectable,
  isNumber,
  onSocketEvent,
  socketController,
} from '@wabot-dev/framework'
import { Socket } from 'socket.io'

class JoinRoomReq {
  @isNumber() roomId!: number
}

@injectable()
class CookieAuthMw implements IHandshakeMiddleware {
  async handle(socket: Socket, container) {
    // throw CustomError to refuse the connection
  }
}

@socketController('chat')
@handshakeMiddlewares([CookieAuthMw])
export class ChatSocketController {
  @onSocketEvent('connection')
  async onConnect(socket: Socket) {
    socket.emit('hello', { ok: true })
  }

  @onSocketEvent('join')
  async onJoin(req: JoinRoomReq, socket: Socket) {
    socket.join(`room:${req.roomId}`)
  }
}
```

- `@socketController('chat')` → namespace `/chat`. Pass `undefined` or `''` for the default namespace `/`.
- `@onSocketEvent('join')` registers a listener. Method signature: `(req, socket?)`. If the first arg type is `Socket`, no body validation is done. Otherwise the body is validated against that DTO class. A `connection` event handler runs once when the socket connects.
- `@handshakeMiddlewares([Mw, ...])` runs the middlewares during the Socket.IO `use(...)` phase, before `connection`. Throw a `CustomError` to refuse the handshake.

If the client uses `socket.emit('join', payload, ack)` the return value of the handler is passed to `ack`. Throwing produces `ack({ error: ... })`. In production only a 4xx `CustomError` shows its message there and in a refused handshake; anything else shows `Internal error` (plus its `humanMessage`) and never the stack (see `CustomError` in `wabot-ops`).

## Boot

The socket layer boots automatically when the project runner finds at least one `@socketController`. Manually: `runSocketControllers([...])`.

Socket.IO attaches to the shared HTTP server (`HttpServerProvider`, singleton), the same one REST and UI controllers use. Set `PORT` in `.env` to change the listen port.

## Rules

- Always type the event parameter — the framework relies on `design:paramtypes` reflection to bind it.
- Socket events can have up to 2 parameters: `(req, socket)`. The framework injects the active `Socket`.
- For auth, prefer `@jwtHandshakeGuard()` / `@apiKeyHandshakeGuard()` (see `wabot-auth`) over a hand-rolled handshake middleware. Authenticating the handshake by cookie requires an origin allowlist — `wabot-auth` explains why.

## Testing

`createSocketHarness({ controllers, register? })` from `@wabot-dev/framework/testing` mounts `@socketController` classes on a private ephemeral-port server; `harness.connect(namespace)` returns a real connected client and `waitForEvent(socket, event)` awaits a server emit. It needs `socket.io-client` installed (`npm install -D socket.io-client`). See the `wabot-testing` skill.
