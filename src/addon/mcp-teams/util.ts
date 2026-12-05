import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** A random URL-safe secret with `bytes` bytes of entropy. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('base64url')
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Base64url SHA-256 of the verifier: PKCE S256 (RFC 7636). */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

/**
 * The IANA time zone a browser reported (`America/Bogota`), in its canonical
 * spelling, or `undefined` for anything that is not one.
 */
export function timeZoneOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 64) return undefined
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname)
}

export function parseUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return undefined
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

/** `https://…`, or `http://` on a loopback host (native clients, RFC 8252), without a fragment. */
export function isAllowedRedirectUri(value: string): boolean {
  const url = parseUrl(value)
  if (!url || url.hash || url.username || url.password) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && isLoopbackHost(url.hostname)
}

/**
 * Whether `requested` is one of `registered`. Exact match, except that a
 * loopback redirect may use any port (RFC 8252 §7.3): native clients pick one
 * when they start.
 */
export function matchesRedirectUri(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true
  const url = parseUrl(requested)
  if (!url || url.protocol !== 'http:' || !isLoopbackHost(url.hostname)) return false
  return registered.some((candidate) => {
    const other = parseUrl(candidate)
    if (!other || other.protocol !== 'http:' || other.hostname !== url.hostname) return false
    return other.pathname === url.pathname && other.search === url.search
  })
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && EMAIL.test(value.trim())
}

/** Rough description of a browser for an admin: "Chrome on macOS". */
export function describeUserAgent(userAgent: string | undefined): string | undefined {
  if (!userAgent) return undefined
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : undefined
  const os = /iPhone|iPad/.test(userAgent)
    ? 'iOS'
    : /Android/.test(userAgent)
      ? 'Android'
      : /Mac OS X/.test(userAgent)
        ? 'macOS'
        : /Windows/.test(userAgent)
          ? 'Windows'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : undefined
  if (browser && os) return `${browser} on ${os}`
  return browser ?? os
}
