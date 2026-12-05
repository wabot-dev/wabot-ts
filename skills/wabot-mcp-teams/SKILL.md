---
name: wabot-mcp-teams
description: Use when an app's MCP servers should be used by a team — teammates connect their own agents (Claude Code, claude.ai, Claude Desktop, Cursor, VS Code) to the app's MCP servers with a role per server, signing in with a passkey, with no external authorization server. Covers @mcpTeam (login sources, roles → permissions, permissions the app checks itself with teammate.can()), passkey(), MCP_TEAMS_URL and MCP_TEAMS_SIGNING_KEY, the owner link printed on first start, McpTeammate in tools (with the person's browser time zone, to give times in it), McpTeamDirectory to find members by email or id in app code, signing in from the app's own pages (signInWithPasskey without a request), the team administration tools the agent gets (inviteTeammate, confirmTeammate, setRole, revokeAccess, removeTeammate, setTeamRole, listTeammates, listInvitations, revokeInvitation, listRoles), the invitation + passkey + confirmation-code flow, the four pages the app owns (@mcpTeamPage join/login/consent/error, McpTeam, islands with @wabot-dev/framework/mcp-teams/client), storage, and testing. For OAuth against your own authorization server (Auth0, Keycloak…) use `oauth` in wabot-mcp instead.
---

# MCP Teams

`@mcpTeam` turns an app's `@mcpServer`s into servers a **team** uses from its own agents. The app is its own OAuth authorization server: there is no Auth0 or Keycloak to set up.

- People join by **invitation** and sign in with a **passkey** (Touch ID, Windows Hello, a phone, a security key). No passwords, no email sending.
- Each member has a **role per server** (`lector` on `pedidos`, `contador` on `facturacion`). A role is a list of permissions; a permission is an `@mcpScopes` scope on a tool. Tools the member cannot use are not even listed.
- The **owner** and **admins** run the team from their agent: "invite ana@acme.com as lector", "make Ana editor", "remove Ana". Changes apply on the member's next request — tokens are never trusted for the role.
- Each member connects with whatever agent they use: `claude mcp add`, a claude.ai custom connector, Cursor, VS Code.

There is one team per app. Every server with `@mcpTeam` shares its members; roles are per server.

## Setup

```bash
npm install @simplewebauthn/server @simplewebauthn/browser
```

`@simplewebauthn/server` verifies passkeys on the server (loaded only when a server uses `passkey()`); `@simplewebauthn/browser` runs the passkey ceremonies in the pages' islands.

```typescript
// src/orders/OrdersMcpServer.ts
import { mcpServer } from '@wabot-dev/framework'
import { mcpTeam, passkey } from '@wabot-dev/framework/mcp-teams'
import { OrdersTools } from './OrdersTools'

@mcpServer({ name: 'pedidos', title: 'Pedidos', path: '/pedidos', tools: [OrdersTools] })
@mcpTeam({
  login: [passkey()],
  roles: {
    lector: ['orders:read'],
    editor: ['orders:read', 'orders:cancel'],
  },
})
export class OrdersMcpServer {}
```

- `name` is required: it is the server's identifier in roles, invitations and admin tools (`setRole ana pedidos editor`). Don't rename it once people have roles.
- `login`: the ways to sign in on this server. Today: `passkey()`.
- `roles`: role name → permissions. At least one role; `owner` and `admin` are reserved. Role names are identifiers (`/^[A-Za-z][A-Za-z0-9_-]*$/`).
- `permissions` (optional): permission → what it allows, for the permissions the app checks itself (see below). `team:manage` is reserved.
- Don't combine with `oauth` (the server would have two authorization servers) nor with `@jwtGuard` / `@apiKeyGuard`.

Permissions are the scopes of the tools:

```typescript
@tools()
export class OrdersTools {
  constructor(private teammate: McpTeammate) {}

  @description('List the orders')
  @mcpScopes('orders:read')
  listOrders() { ... }

  @description('Cancel an order')
  @mcpScopes('orders:cancel')
  cancelOrder(args: CancelOrderArgs) { ... }
}
```

A tool without `@mcpScopes` is available to everyone with any role on the server.

Some permissions are not a tool's scope: a rule about data ("sees every record, not only their own") or a check inside a generic tool. The app checks those itself with `teammate.can()`. Declare them in `permissions`, saying what each one allows:

```typescript
@mcpTeam({
  login: [passkey()],
  roles: {
    vendedor: ['crm:read', 'crm:write'],
    gerente: ['crm:read', 'crm:write', 'crm:all'],
  },
  permissions: { 'crm:all': 'Sees every record, not only their own' },
})
```

```typescript
@description('List my deals')
@mcpScopes('crm:read')
async listDeals() {
  const all = this.teammate.can('crm:all')
  return all ? this.deals.findAll() : this.deals.findByOwnerId(this.teammate.id)
}
```

Roles grant them like any permission, and the owner has them all. `listRoles` shows the admin what each one allows, so you may describe tool scopes there too.

At startup the app logs a warning (`wabot:mcp-teams`) for a permission no tool asks for and `permissions` does not declare (a typo), for a declared permission no role grants, and for a scope no role grants (a tool only the owner can use).

### Environment

```bash
MCP_TEAMS_URL=https://mcp.acme.com          # the app's public origin: no path
MCP_TEAMS_SIGNING_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
MCP_TEAMS_LANGUAGE=es                       # optional: en (default) or es
WABOT_TRUST_PROXY=1                         # behind a load balancer or tunnel (see below)
```

- `MCP_TEAMS_URL` is the issuer of every token and the domain passkeys are bound to. **Choose the final domain before inviting anyone**: passkeys created on one domain don't work on another, so moving the app means everybody joins again. Outside production it defaults to `http://localhost:<PORT>`.
- `MCP_TEAMS_SIGNING_KEY` is a P-256 private key in PEM (newlines or `\n`) that signs the access tokens. Generate it with `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256`. Outside production one is generated in `.wabot/mcp-teams/signing-key.pem`.
- Both are required in production (`NODE_ENV=production`): the app refuses to start without them.
- `MCP_TEAMS_LANGUAGE` is the language of what the framework writes for people: the titles of the administration tools and their confirmation forms (both shown by the agent's client), and the error messages (`describeError`, and what the passkey endpoints answer to the islands). `en` or `es`; set it to the language of your pages. Tool names, results and descriptions stay in English: they are for the model, which answers in the person's language. Give your own tools titles in the same language as your pages (see `@toolOptions` in `wabot-mcp`).
- Behind a tunnel (ngrok) for claude.ai, set `MCP_TEAMS_URL` to the tunnel's https origin.
- Behind a load balancer, reverse proxy or tunnel, set `WABOT_TRUST_PROXY` (how many proxies are in front, e.g. `1`). The sign-in and registration limits count per client address; without it every client shares the proxy's address and therefore one limit. See `wabot-ops`.

### First start: the owner

While the team has no owner, every start prints a single-use link (valid 24 hours):

```
  →  MCP Teams has no owner yet. Open this single-use link within 24 hours to become the owner
     (a new one is made on every start until someone does):

     https://mcp.acme.com/team/join?token=…
```

Whoever opens it, types their email and creates a passkey becomes the owner. Open it yourself right after the first deploy. The owner can do everything on every server, without a role.

## The pages — `@mcpTeamPage`

The framework runs the OAuth endpoints (`/_teams/*`, `/.well-known/oauth-authorization-server`) and sends people's browsers to four pages **the app owns**, so they look like the app and speak its language:

| Page      | When                                                             | Query       |
| --------- | ---------------------------------------------------------------- | ----------- |
| `join`    | An invitation link (or the owner link): create a passkey to join | `?token=`   |
| `login`   | An agent asks to connect and this browser is not signed in       | `?request=` |
| `consent` | Signed in: allow this agent to use this server as you            | `?request=` |
| `error`   | Something the person must read (no access, expired request…)     | `?error=`   |

Mark one `@view` per kind with `@mcpTeamPage(kind)`. The app refuses to start if one is missing or repeated. On a controller with `@mcpTeamPage`, the framework adds to every view and action: `Cache-Control: no-store`, `frame-ancestors 'none'` (no framing), `Referrer-Policy: no-referrer`, and it refuses cross-site `POST`s (Fetch Metadata / `Origin`). So pages need no CSRF tokens; never put secrets in them other than what `McpTeam` returns.

`McpTeam` (inject it in the controller) is what the pages need:

- `invitation(token)` → `{ status, kind: 'member' | 'owner', email?, name?, roles: [{ server, title?, role }], sources, expiresAt, joinRequest? }` — `joinRequest` is this browser's registration (`pending` with its `code`, `confirmed`, `rejected`).
- `loginRequest(request)` → `{ id, client: { id, name?, redirectHost, … }, server: { name, title? }, sources, scopes }`.
- `authorizationRequest(request)` → the same plus `teammate: { email, name?, role?, teamRole? }`.
- `approve(request)` / `deny(request)` → a redirect back to the agent. Call them from `@action`s.
- `teammate()` → who is signed in on this browser; `connectOptions()` → per server they can use, how to add it to each agent (`claudeCode` command, `url`, `cursor` and `vscode` install links).
- `switchAccount(request)` → "Use another account" on the consent page: signs the browser out and goes to the login page of the same request, where the passkey prompt lets the person pick another account. Call it from an `@action`.
- `describeError(code)` → `{ code, message }`, the message in `MCP_TEAMS_LANGUAGE`.
- `signOut()`.

The browser side — from `@wabot-dev/framework/mcp-teams/client`, for islands: `passkeysSupported()`, `joinWithPasskey({ token, email?, name? })` → `{ status: 'pending', code } | { status: 'confirmed' }`, `waitForConfirmation({ token })`, `joinStatus(token)`, `signInWithPasskey({ request })` (navigates on by itself; without `request` it only signs the browser in, see below). They throw `McpTeamClientError`: `message` in `MCP_TEAMS_LANGUAGE`, `status`, and `code` (`passkey_unknown`, `too_many_attempts`…, see `McpTeamErrorCode`) for a page in another language to show its own text. Without a `code`, the answer came from something in between (a proxy's 502 or 503).

Copy these files into `src/membership/` and adapt the text and look (see `wabot-ui` for views and islands). Keep what each page shows: the consent page must show the client's name **and where it returns** (`client.redirectHost`) — that is how a person notices a look-alike agent.

```tsx
// src/membership/MembershipController.tsx
import {
  McpTeam,
  McpTeamErrorDto,
  McpTeamInvitationDto,
  mcpTeamPage,
  McpTeamRequestDto,
} from '@wabot-dev/framework/mcp-teams'
import { action, actionUrl, uiController, view } from '@wabot-dev/framework/ui'
import { ConnectOptions } from './ConnectOptions'
import JoinTeam from './JoinTeam.island'
import { Page } from './Page'
import SignIn from './SignIn.island'

@uiController('/team')
export class MembershipController {
  constructor(private team: McpTeam) {}

  @view({ path: 'join', title: 'Join the team' })
  @mcpTeamPage('join')
  async join(input: McpTeamInvitationDto) {
    const invitation = await this.team.invitation(input.token)
    const me = await this.team.teammate()
    const joined =
      me &&
      (invitation.joinRequest?.status === 'confirmed' ||
        (invitation.status === 'used' &&
          (invitation.kind === 'owner' || invitation.email === me.email)))
    if (joined) {
      return (
        <Page title="You are in">
          <p>Signed in as {me.email}. Connect your agent:</p>
          <ConnectOptions options={await this.team.connectOptions()} />
        </Page>
      )
    }
    if (invitation.status !== 'open') {
      return (
        <Page title="This invitation cannot be used">
          <p>It was {invitation.status}. Ask an admin of your team for a new one.</p>
        </Page>
      )
    }
    const pending =
      invitation.joinRequest?.status === 'pending' ? invitation.joinRequest.code : undefined
    return (
      <Page title={invitation.kind === 'owner' ? 'Become the owner' : 'Join the team'}>
        {invitation.kind === 'owner' ? (
          <p>This link makes you the owner of the team. It works once.</p>
        ) : (
          <p>
            Invitation for{' '}
            {invitation.name ? `${invitation.name} (${invitation.email})` : invitation.email}:{' '}
            {invitation.roles.map((r) => `${r.role} on ${r.title ?? r.server}`).join(', ')}.
          </p>
        )}
        <JoinTeam token={input.token} owner={invitation.kind === 'owner'} pendingCode={pending} />
      </Page>
    )
  }

  @view({ path: 'login', title: 'Sign in' })
  @mcpTeamPage('login')
  async login(input: McpTeamRequestDto) {
    const request = await this.team.loginRequest(input.request)
    return (
      <Page title="Sign in">
        <p>
          <strong>{request.client.name ?? request.client.id}</strong> wants to connect to{' '}
          <strong>{request.server.title ?? request.server.name}</strong>. Sign in to continue.
        </p>
        <SignIn request={request.id} />
      </Page>
    )
  }

  @view({ path: 'consent', title: 'Allow access' })
  @mcpTeamPage('consent')
  async consent(input: McpTeamRequestDto) {
    const { id, client, server, teammate, scopes } = await this.team.authorizationRequest(
      input.request,
    )
    return (
      <Page title="Allow access">
        <p>
          <strong>{client.name ?? client.id}</strong> wants to use{' '}
          <strong>{server.title ?? server.name}</strong> as {teammate.email}
          {teammate.role ? ` (${teammate.role})` : ''}.
        </p>
        <p>
          It will return to <strong>{client.redirectHost}</strong>. Permissions:{' '}
          {scopes.length > 0 ? scopes.join(', ') : 'none'}.
        </p>
        <div class="actions">
          <form method="post" action={actionUrl('/team', 'approve')}>
            <input type="hidden" name="request" value={id} />
            <button type="submit">Allow</button>
          </form>
          <form method="post" action={actionUrl('/team', 'deny')}>
            <input type="hidden" name="request" value={id} />
            <button type="submit" class="secondary">
              Deny
            </button>
          </form>
        </div>
        <form method="post" action={actionUrl('/team', 'switchAccount')}>
          <input type="hidden" name="request" value={id} />
          <button type="submit" class="link">
            Not {teammate.email}? Use another account
          </button>
        </form>
      </Page>
    )
  }

  @view({ path: 'error', title: 'Something went wrong' })
  @mcpTeamPage('error')
  error(input: McpTeamErrorDto) {
    const error = this.team.describeError(input.error)
    return (
      <Page title="Something went wrong">
        <p>{error.message}</p>
      </Page>
    )
  }

  @action()
  approve(input: McpTeamRequestDto) {
    return this.team.approve(input.request)
  }

  @action()
  deny(input: McpTeamRequestDto) {
    return this.team.deny(input.request)
  }

  @action()
  switchAccount(input: McpTeamRequestDto) {
    return this.team.switchAccount(input.request)
  }
}
```

```tsx
// src/membership/JoinTeam.island.tsx
import {
  joinWithPasskey,
  passkeysSupported,
  waitForConfirmation,
} from '@wabot-dev/framework/mcp-teams/client'
import { island, useEffect, useSignal } from '@wabot-dev/framework/ui'

interface Props {
  token: string
  /** The first-start link: the person types their email and becomes the owner. */
  owner: boolean
  /** This browser already registered: the code to give the admin. */
  pendingCode?: string
}

function message(err: unknown): string {
  if (err instanceof Error && err.name === 'NotAllowedError') return 'The passkey was not created.'
  return err instanceof Error ? err.message : 'Something went wrong.'
}

function JoinTeam({ token, owner, pendingCode }: Props) {
  const supported = useSignal(true)
  const code = useSignal(pendingCode ?? '')
  const error = useSignal('')
  const busy = useSignal(false)
  const email = useSignal('')
  const name = useSignal('')

  async function waitForAdmin() {
    const status = await waitForConfirmation({ token })
    if (status === 'confirmed') window.location.reload()
    else if (status === 'rejected') error.value = 'An admin confirmed another registration.'
    else error.value = 'This invitation can no longer be used.'
  }

  useEffect(() => {
    supported.value = passkeysSupported()
    if (pendingCode) void waitForAdmin()
  }, [])

  async function join(event: Event) {
    event.preventDefault()
    busy.value = true
    error.value = ''
    try {
      const result = await joinWithPasskey(
        owner ? { token, email: email.value, name: name.value } : { token },
      )
      if (result.status === 'confirmed') {
        window.location.reload()
        return
      }
      code.value = result.code ?? ''
      void waitForAdmin()
    } catch (err) {
      error.value = message(err)
    } finally {
      busy.value = false
    }
  }

  if (!supported.value) {
    return <p role="alert">This browser cannot create passkeys. Open the link in another one.</p>
  }
  if (code.value) {
    return (
      <div>
        <p>Give this code to your admin, so they can confirm it is you:</p>
        <p class="code">{code.value}</p>
        <p>Keep this page open: it continues by itself once they confirm.</p>
        {error.value && <p role="alert">{error.value}</p>}
      </div>
    )
  }
  return (
    <form onSubmit={join}>
      {owner && (
        <>
          <label>
            Your email
            <input
              type="email"
              required
              value={email.value}
              onInput={(e) => (email.value = (e.target as HTMLInputElement).value)}
            />
          </label>
          <label>
            Your name
            <input
              value={name.value}
              onInput={(e) => (name.value = (e.target as HTMLInputElement).value)}
            />
          </label>
        </>
      )}
      <button type="submit" disabled={busy.value}>
        Create a passkey and join
      </button>
      {error.value && <p role="alert">{error.value}</p>}
    </form>
  )
}

export default island(JoinTeam)
```

```tsx
// src/membership/SignIn.island.tsx
import { signInWithPasskey } from '@wabot-dev/framework/mcp-teams/client'
import { island, useSignal } from '@wabot-dev/framework/ui'

/** Sign in with a passkey; the browser then goes on by itself (consent, or back to the agent). */
function SignIn({ request }: { request: string }) {
  const error = useSignal('')
  const busy = useSignal(false)

  async function signIn() {
    busy.value = true
    error.value = ''
    try {
      await signInWithPasskey({ request })
    } catch (err) {
      error.value =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Sign-in was cancelled.'
          : err instanceof Error
            ? err.message
            : 'Something went wrong.'
    } finally {
      busy.value = false
    }
  }

  return (
    <div>
      <button type="button" onClick={signIn} disabled={busy.value}>
        Sign in with a passkey
      </button>
      {error.value && <p role="alert">{error.value}</p>}
    </div>
  )
}

export default island(SignIn)
```

```tsx
// src/membership/ConnectOptions.tsx
import type { IMcpTeamConnectOption } from '@wabot-dev/framework/mcp-teams'

/** How to add each server the member can use to their agent. */
export function ConnectOptions({ options }: { options: IMcpTeamConnectOption[] }) {
  if (options.length === 0) {
    return <p>You have no access to any server yet. Ask an admin for a role.</p>
  }
  return (
    <div>
      {options.map((option) => (
        <section key={option.server}>
          <h2>
            {option.title ?? option.server}
            {option.role ? ` · ${option.role}` : ''}
          </h2>
          <p>Claude Code, in a terminal:</p>
          <pre>{option.claudeCode}</pre>
          <p>claude.ai or Claude Desktop: add a custom connector with this URL:</p>
          <pre>{option.url}</pre>
          <p>
            <a href={option.cursor}>Add to Cursor</a> ·{' '}
            <a href={option.vscode}>Install in VS Code</a>
          </p>
        </section>
      ))}
    </div>
  )
}
```

```tsx
// src/membership/Page.tsx — the frame of every team page; use the app's own layout and styles.
import type { ComponentChildren } from '@wabot-dev/framework/ui'

export function Page({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  )
}
```

The page path (`/team` here) is the app's choice; the framework finds the pages by `@mcpTeamPage`. The team pages need no route params and must not be behind the app's own auth guards.

## Your own pages — who is signed in

The browser session is a cookie for the whole app (`Path=/`, 7 days), so any page of the app can ask who is signed in: inject `McpTeam` and call `teammate()`. It works outside the four team pages too.

When nobody is signed in, for example because the session expired, the page signs the person in by itself. It shows an island that calls `signInWithPasskey()` **without** `request`: the browser is signed in, the result is `{ redirect: null }`, and the island reloads the page:

```tsx
// src/settings/SignIn.island.tsx
import { island, useSignal } from '@wabot-dev/framework/ui'
import { McpTeamClientError, signInWithPasskey } from '@wabot-dev/framework/mcp-teams/client'

function SignIn() {
  const error = useSignal('')
  async function signIn() {
    try {
      await signInWithPasskey()
      window.location.reload()
    } catch (err) {
      error.value = err instanceof McpTeamClientError ? err.message : 'Could not sign in'
    }
  }
  return (
    <div>
      <button type="button" onClick={signIn}>
        Sign in with your passkey
      </button>
      {error.value && <p role="alert">{error.value}</p>}
    </div>
  )
}

export default island(SignIn)
```

```tsx
@uiController({ path: '/settings', middlewares: [SensitivePageGuard] })
export class SettingsController {
  constructor(private team: McpTeam) {}

  @view()
  async index() {
    const me = await this.team.teammate()
    if (!me)
      return (
        <Page title="Sign in">
          <SignIn />
        </Page>
      )
    return <Page title="Settings">…</Page>
  }
}
```

The person must be a member with a passkey on this device. A page where people type a secret or see their data uses `SensitivePageGuard` (see `wabot-ui`), which gives it the same protections as the team pages. Don't put `@mcpTeamPage` on your own pages: it only marks the four team pages.

## Joining the team

1. An admin asks their agent: "invite ana@acme.com as lector on pedidos". `inviteTeammate` answers with a link (valid 7 days by default, `days` 1–30). The admin sends it to Ana however they like.
2. Ana opens it and creates a passkey. Her page shows a code like `K7P-4QX` and waits.
3. Ana tells the admin the code (chat, call). The admin asks: "confirm Ana, her code is K7P-4QX". `confirmTeammate` shows a confirmation form ("Confirm that the passkey registered from Safari on macOS 2 minutes ago is Ana <ana@acme.com>? They will join as lector on pedidos."); on accept, Ana's page continues by itself and she is in.

The browser's time zone travels with the registration, and the member gets it once confirmed. Each later passkey sign-in updates it, from the login page or an app page. It is the browser's IANA zone, checked on the server; anything else is ignored. That is `teammate.timeZone`.

The code is what ties the passkey to the person the admin invited: if the link leaks, a stranger registering with it gets a different code, the admin never confirms it, and confirming Ana's rejects the others. Inviting the same email again revokes the previous link.

Then Ana connects her agent — the page shows how (`connectOptions()`):

- **Claude Code**: `claude mcp add --transport http pedidos https://mcp.acme.com/pedidos`, then `/mcp` → Authenticate.
- **claude.ai / Claude Desktop**: Settings → Connectors → Add custom connector → the URL.
- **Cursor, VS Code**: the install links, or the URL in their MCP config.

The browser opens `login` (passkey) and `consent` once per agent; the consent is remembered, so reconnecting the same agent goes straight back. The browser stays signed in for a week: on a shared computer, the consent page's "Use another account" (`switchAccount`) lets the next person sign in with their own passkey.

## The administration tools

Every `@mcpTeam` server also exposes these tools to the owner and admins (permission `team:manage`); members don't see them:

| Tool               | Does                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `inviteTeammate`   | Invite an email with a role (`role` + `server`, default this server, or `roles: ["server:role"]`) |
| `confirmTeammate`  | Confirm a registration by its code                                                                |
| `listTeammates`    | Members, their team role and their role per server                                                |
| `listInvitations`  | Open invitations and registrations waiting for confirmation                                       |
| `revokeInvitation` | Revoke the open invitation for an email                                                           |
| `setRole`          | Give a member a role on a server, or change it                                                    |
| `revokeAccess`     | Take away a member's role on a server (and its tokens)                                            |
| `removeTeammate`   | Remove a member from the team: every role, passkey, session and token                             |
| `setTeamRole`      | Owner only: make a member `admin`, hand over `owner`, or back to `none`                           |
| `listRoles`        | The roles of each server, their permissions, and what the declared permissions allow              |

Changes ask for confirmation with a form (elicitation), written in `MCP_TEAMS_LANGUAGE`. The form has no fields: the client's accept button is the yes, and the message ends saying what the buttons do, because the client names them ("Enviar" on claude.ai in Spanish). A client without forms gets "Not done: this action needs a confirmation form…" and nothing changes. An admin has `team:manage` and their own server role; they can't change the owner or other admins.

## In tools — `McpTeammate`

Inject `McpTeammate` in a `@tools` class to know who is calling, read fresh on every request:

- `id`, `email`, `name`, `server` (the server answering), `role` (on that server; none for an owner or admin without one), `teamRole` (`owner` | `admin` | undefined), `permissions`, `attributes`, `can(permission)`, `timeZone` (see below).
- `Auth` is also assigned (`{ id, email, role?, teamRole? }`) and audit entries name the member.

The framework decides who may call which tool. Rules about the data ("Ana only sees her region's orders") are the app's: read them from your own tables by `teammate.id` or `teammate.email`.

**Times in the person's time zone.** A tool call has no browser, and dates leave the app in UTC, so the agent ends up saying "it arrived at 16:30 UTC". `teammate.timeZone` is the IANA zone (`America/Bogota`) of the browser the person joined with or last signed in with a passkey. It is `undefined` for members who have not done either since the app started recording it. Give the times a person will read as ISO 8601 with the offset of that zone (`2026-12-04T16:30:00-05:00`). The hour is the one they see, the string still names the exact instant and goes back into any tool as is, and it needs no locale: the model writes it in the person's language. Return the field as a string (`@isString()`), saying so in its description:

```typescript
/** `2026-12-04T16:30:00-05:00`: the instant, written where the person is (UTC without a zone). */
function inTheirZone(date: Date, timeZone = 'UTC'): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset', // GMT-05:00, or GMT at UTC
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  )
  const offset = parts.timeZoneName!.replace('GMT', '') || '+00:00'
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`
}

export class TaskDto {
  @isString()
  @description('When it is due, in the time zone of the person asking (ISO 8601 with its offset)')
  dueAt!: string
}
// in the tool: dueAt: inTheirZone(task.dueAt, this.teammate.timeZone)
```

It is the same instant, so it goes back into any `@isDate` argument as is: `@isDate` takes instants, and the offset they come with does not change them. A calendar day (a deal's expected close date, a birthday) is not an instant: take it as a `YYYY-MM-DD` string, and it means the same day for everyone. Widgets and pages run in the person's browser, so they format dates there and need none of this.

## The team in app code — `McpTeamDirectory`

To assign something to a person by email ("give the task to Ana"), show emails instead of member ids, or offer a list to pick from, inject `McpTeamDirectory` in a `@tools` class or a service:

```typescript
import { McpTeamDirectory } from '@wabot-dev/framework/mcp-teams'

@tools()
export class TaskTools {
  constructor(
    private teammate: McpTeammate,
    private directory: McpTeamDirectory,
  ) {}

  @description('Assign a task to a teammate by email')
  async assignTask(args: AssignTaskArgs) {
    const person = await this.directory.byEmail(args.assigneeEmail)
    if (!person)
      throw new CustomError({
        httpCode: 404,
        message: `No teammate with email ${args.assigneeEmail}`,
      })
    // store person.id: the member id, the same as McpTeammate.id
  }
}
```

- `list()`, `byEmail(email)` (any case) and `byId(id)` give active members only, as `{ id, email, name?, teamRole?, roles, timeZone? }`, with `roles` a map of server name → role. A removed member is `undefined`.
- Store the member `id` in your tables, never the email: the email is how people name someone, the id is what stays.
- It only reads. Changing the team is the administration tools' job.

## What happens on each request

- The agent sends a 15-minute access token (ES256, audience = the server's URL) and refreshes it with a rotating refresh token (30 days idle). A reused refresh token revokes its whole family.
- Every request reads the member and their role again: removing someone, or changing a role, applies on their next request with the same token. A member without a role on a server gets `401` there; a tool call without the permission gets `403` naming it.
- When an admin changes what a member may use (`setRole`, `revokeAccess`, `setTeamRole`, `removeTeammate`), the member's agents listening for it (`subscriptions/listen` with `toolsListChanged`, as Claude Code does) get `notifications/tools/list_changed` and list their tools again without reconnecting. Only that member's streams are told; with Postgres it reaches every instance.
- Agents register themselves: dynamic client registration (public clients, https or loopback redirects) or, for clients that use one, a Client ID Metadata Document, fetched with SSRF protection.

## Storage

Members, roles, passkeys, invitations, clients, grants and refresh tokens are framework repositories in the `wabot` schema (`team_member`, `team_member_role`, `team_passkey`, `team_identity`, `team_invitation`, `team_join_request`, `team_client`, `team_grant`, `team_authorization`, `team_refresh_token`): Postgres with `DATABASE_URL`, the in-memory store (persisted to `.wabot/`) without it. Membership and invitation changes are recorded in the audit log, stream `team`. Browser sessions are a signed cookie (7 days).

## Testing

Tools that inject `McpTeammate` are tested with an instance:

```typescript
import { McpTeammate } from '@wabot-dev/framework/mcp-teams'

const ana = new McpTeammate({
  id: 'm1',
  server: 'pedidos',
  email: 'ana@acme.test',
  role: 'lector',
  permissions: ['orders:read'],
  attributes: {},
  timeZone: 'America/Bogota',
})
const tools = new OrdersTools(ana)
```

Or through MCP, with a test server that lists the same tools without `@mcpTeam`: `createMcpHarness({ servers: [OrdersTestServer], register: [[McpTeammate, ana]] })`. The roles, sign-in and admin flows are the framework's and tested there.

## Rules

- Choose the final `MCP_TEAMS_URL` before inviting anyone; keep `MCP_TEAMS_SIGNING_KEY` secret and stable (rotating it invalidates the access tokens in use and every browser session; agents get new tokens with their refresh token).
- `@mcpServer` `name` is an identifier people type: short, lowercase, never renamed.
- Every tool that does something sensitive has an `@mcpScopes` permission, and some role grants it.
- The consent page always shows the client's name and `redirectHost`. Team pages carry no tokens or secrets of their own and are never behind the app's guards.
- Open the owner link yourself right after the first deploy.
- Data rules per member are the app's, in its own tables, keyed by `teammate.id`.
- Today members sign in with passkeys only, one passkey per member; a member who loses theirs is removed and invited again.
