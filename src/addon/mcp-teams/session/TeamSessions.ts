import { createHmac } from 'node:crypto'
import { type Request, type Response } from 'express'

import { singleton } from '@/core/injection'
import { McpTeamSigner } from '../McpTeamSigner'
import { randomToken, safeEqual } from '../util'

/** A browser session lasts a week. */
export const SESSION_SECONDS = 7 * 24 * 60 * 60
/** A passkey ceremony must finish within five minutes. */
export const CHALLENGE_SECONDS = 5 * 60

export interface ITeamChallenge {
  /** WebAuthn challenge (base64url). */
  value: string
  purpose: 'login' | 'join'
  /** For `join`: the invitation, and who registers (the owner link asks for it). */
  invitationId?: string
  email?: string
  name?: string
  /** WebAuthn user handle (base64url) chosen for the registration. */
  userId?: string
  expiresAt: number
}

/**
 * The team's browser session: a signed cookie (HMAC, key derived from
 * `MCP_TEAMS_SIGNING_KEY`), so nothing is stored server-side. It remembers
 * the member, the sources they signed in with and when, and an ongoing passkey
 * ceremony. The member is still looked up on every use.
 */
export interface ITeamSession {
  /** Random id: pending authorization requests are bound to it. */
  sid: string
  memberId?: string
  /** Source name → when the person signed in with it. */
  sources: Record<string, number>
  challenge?: ITeamChallenge
  /** The code of this browser's pending join request, to show it again on reload. */
  joinCode?: { requestId: string; code: string }
  expiresAt: number
}

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const name = part.slice(0, index).trim()
    if (!name || name in cookies) continue
    try {
      cookies[name] = decodeURIComponent(part.slice(index + 1).trim())
    } catch {
      // ignore a malformed cookie
    }
  }
  return cookies
}

@singleton()
export class TeamSessions {
  readonly cookieName: string
  private readonly secure: boolean
  private readonly key: Buffer

  constructor(signer: McpTeamSigner) {
    this.secure = signer.issuer.startsWith('https:')
    // __Host- pins the cookie to this origin: no Domain, Path=/, Secure.
    this.cookieName = this.secure ? '__Host-wabot-team' : 'wabot-team'
    this.key = signer.deriveKey('session-cookie')
  }

  create(): ITeamSession {
    return { sid: randomToken(18), sources: {}, expiresAt: Date.now() + SESSION_SECONDS * 1000 }
  }

  read(req: Request): ITeamSession | undefined {
    const raw = parseCookies(req.headers.cookie)[this.cookieName]
    if (!raw) return undefined
    const dot = raw.lastIndexOf('.')
    if (dot < 0) return undefined
    const payload = raw.slice(0, dot)
    if (!safeEqual(this.sign(payload), raw.slice(dot + 1))) return undefined
    try {
      const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
      if (typeof session?.sid !== 'string' || !(session.expiresAt > Date.now())) return undefined
      session.sources ??= {}
      return session as ITeamSession
    } catch {
      return undefined
    }
  }

  /** The current session, or a new one (not written until `write`). */
  readOrCreate(req: Request): ITeamSession {
    return this.read(req) ?? this.create()
  }

  write(res: Response, session: ITeamSession): void {
    const payload = Buffer.from(JSON.stringify(session)).toString('base64url')
    const maxAge = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000))
    this.setCookie(res, `${payload}.${this.sign(payload)}`, maxAge)
  }

  clear(res: Response): void {
    this.setCookie(res, '', 0)
  }

  /** Sign a member in: a new session id (no fixation), keeping nothing from before. */
  signIn(previous: ITeamSession | undefined, memberId: string, source: string): ITeamSession {
    const keepSources = previous?.memberId === memberId ? previous.sources : {}
    return {
      ...this.create(),
      memberId,
      sources: { ...keepSources, [source]: Date.now() },
    }
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url')
  }

  private setCookie(res: Response, value: string, maxAge: number): void {
    const attributes = [
      `${this.cookieName}=${value}`,
      'Path=/',
      `Max-Age=${maxAge}`,
      'HttpOnly',
      'SameSite=Lax',
      ...(this.secure ? ['Secure'] : []),
    ]
    // One cookie per response: a later write replaces an earlier one.
    const current = res.getHeader('Set-Cookie')
    const others = (Array.isArray(current) ? current : current ? [String(current)] : []).filter(
      (cookie) => !cookie.startsWith(`${this.cookieName}=`),
    )
    res.setHeader('Set-Cookie', [...others, attributes.join('; ')])
  }
}
