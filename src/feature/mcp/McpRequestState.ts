import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Env } from '@/core/env'
import { singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import { McpError } from './McpError'
import type { IMcpInputAnswer } from './McpInput'

const logger = new Logger('wabot:mcp')

export interface IMcpRequestStateContent {
  /** Digest of who asked: the state is refused for anyone else. */
  principal: string
  /** Digest of the original request (method and parameters): refused on any other. */
  request: string
  /** Every answer so far, each bound to the question it answers. */
  answers: Record<string, IMcpInputAnswer>
  /** Questions asked in the round this state closes: key → question digest. */
  asked: Record<string, string>
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** SHA-256 of a value's canonical JSON (sorted keys), base64url. */
export function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('base64url')
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/**
 * Signs the `requestState` of multi round-trip requests. It travels through
 * the client, so it is attacker-controlled input: HMAC-protected, bound to
 * the caller and to the original request, and short-lived.
 *
 * `MCP_STATE_SECRET` must be set (and shared) when several instances serve
 * the same server: without it each process signs with its own random key,
 * and a retry that reaches another instance, or comes after a restart, is
 * refused. `MCP_STATE_TTL_SECONDS` (default 900) bounds how long the user
 * has to answer.
 */
@singleton()
export class McpRequestStateSigner {
  private readonly key: Buffer
  private readonly ephemeral: boolean
  private readonly ttlMs: number
  private warned = false

  constructor(env: Env) {
    const secret = env.requireString('MCP_STATE_SECRET', { default: '' })
    this.ephemeral = secret === ''
    this.key = this.ephemeral ? randomBytes(32) : Buffer.from(secret, 'utf8')
    this.ttlMs = env.requireNumber('MCP_STATE_TTL_SECONDS', { default: 900 }) * 1000
  }

  sign(content: IMcpRequestStateContent): string {
    if (this.ephemeral && !this.warned) {
      this.warned = true
      logger.warn(
        'MCP_STATE_SECRET is not set: request state is signed with a per-process key, so a retry that reaches another instance or comes after a restart is refused',
      )
    }
    const payload = Buffer.from(
      JSON.stringify({
        v: 1,
        exp: Date.now() + this.ttlMs,
        p: content.principal,
        r: content.request,
        a: content.answers,
        k: content.asked,
      }),
    ).toString('base64url')
    return `${payload}.${this.mac(payload)}`
  }

  /** The state's content, or `-32602` if it was tampered with, expired or belongs elsewhere. */
  verify(
    token: unknown,
    expected: Pick<IMcpRequestStateContent, 'principal' | 'request'>,
  ): IMcpRequestStateContent {
    const invalid = (why: string) => McpError.invalidParams(`Invalid params: requestState ${why}`)
    if (typeof token !== 'string') throw invalid('must be a string')
    const [payload, mac, extra] = token.split('.')
    if (!payload || !mac || extra !== undefined) throw invalid('is not one this server issued')
    const expectedMac = Buffer.from(this.mac(payload))
    const givenMac = Buffer.from(mac)
    if (givenMac.length !== expectedMac.length || !timingSafeEqual(givenMac, expectedMac)) {
      throw invalid('failed verification')
    }
    let state: any
    try {
      state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    } catch {
      throw invalid('failed verification')
    }
    if (state?.v !== 1) throw invalid('is not one this server issued')
    if (typeof state.exp !== 'number' || Date.now() > state.exp) throw invalid('expired')
    if (state.p !== expected.principal) throw invalid('belongs to another caller')
    if (state.r !== expected.request) throw invalid('belongs to another request')
    return {
      principal: state.p,
      request: state.r,
      answers: isRecord(state.a) ? state.a : {},
      asked: isRecord(state.k) ? state.k : {},
    }
  }

  private mac(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url')
  }
}
