// Browser helpers for the team pages' islands: the passkey ceremonies against
// the framework's /_teams endpoints. Client-safe: no Node imports.
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser'

const PREFIX = '/_teams'

export type McpTeamJoinStatus =
  'none' | 'pending' | 'confirmed' | 'rejected' | 'expired' | 'revoked'

/**
 * A refusal from the team: `message` is in the team's language
 * (`MCP_TEAMS_LANGUAGE`); `code` (`McpTeamErrorCode`, e.g. `passkey_unknown`,
 * `too_many_attempts`) lets a page show its own text instead.
 */
export class McpTeamClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message)
    this.name = 'McpTeamClientError'
  }
}

async function call<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(`${PREFIX}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: { 'Content-Type': 'application/json', ...init.headers },
  })
  const text = await response.text()
  let parsed: any = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    // not JSON
  }
  if (!response.ok) {
    // A proxy or tunnel in between answers without our JSON (a 502, a 503…).
    throw new McpTeamClientError(
      parsed?.error?.message ?? `Request failed with status ${response.status}`,
      response.status,
      typeof parsed?.error?.code === 'string' ? parsed.error.code : undefined,
    )
  }
  return parsed as T
}

function post<T>(path: string, body: unknown): Promise<T> {
  return call<T>(path, { method: 'POST', body: JSON.stringify(body) })
}

/** Whether this browser can use passkeys at all. */
export function passkeysSupported(): boolean {
  return browserSupportsWebAuthn()
}

/** The browser's IANA time zone: the member's, for the times their agent gives them. */
function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

/**
 * Sign in with a passkey. On the login page, pass its `request`: the browser
 * then goes on by itself, to the consent page or straight back to the agent.
 * From any other page of the app, call it without `request`: it only signs
 * the browser in (`{ redirect: null }`), and the page reloads itself.
 */
export async function signInWithPasskey(
  options: { request?: string; navigate?: boolean } = {},
): Promise<{ redirect: string | null }> {
  const optionsJSON = await post<any>('/passkey/login/options', { request: options.request })
  const response = await startAuthentication({ optionsJSON })
  const result = await post<{ redirect: string | null }>('/passkey/login/verify', {
    request: options.request,
    response,
    timeZone: browserTimeZone(),
  })
  if (result.redirect && options.navigate !== false) window.location.assign(result.redirect)
  return result
}

/**
 * Join the team with an invitation by creating a passkey. With a member
 * invitation the result is `pending` with the `code` to give the admin; with
 * the owner link (which needs `email`, and optionally `name`) it is
 * `confirmed` and the browser is signed in.
 */
export async function joinWithPasskey(options: {
  token: string
  email?: string
  name?: string
}): Promise<{ status: 'pending' | 'confirmed'; code?: string }> {
  const optionsJSON = await post<any>('/passkey/join/options', options)
  const response = await startRegistration({ optionsJSON })
  return post('/passkey/join/verify', {
    token: options.token,
    response,
    timeZone: browserTimeZone(),
  })
}

/** The state of this browser's registration with an invitation. */
export function joinStatus(token: string): Promise<{ status: McpTeamJoinStatus }> {
  return call(`/join/status?token=${encodeURIComponent(token)}`, { method: 'GET' })
}

/**
 * Wait until an admin decides on this browser's registration. Resolves with
 * `confirmed` (the browser is now signed in), `rejected`, `expired` or
 * `revoked`.
 */
export async function waitForConfirmation(options: {
  token: string
  intervalMs?: number
  signal?: AbortSignal
}): Promise<McpTeamJoinStatus> {
  const interval = Math.max(1000, options.intervalMs ?? 3000)
  for (;;) {
    if (options.signal?.aborted) throw new Error('aborted')
    const { status } = await joinStatus(options.token)
    if (status !== 'pending') return status
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
}
