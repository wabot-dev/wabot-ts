import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { request } from 'node:https'
import { isIP } from 'node:net'

import { singleton } from '@/core/injection'

const MAX_BYTES = 64 * 1024
const TIMEOUT_MS = 5000

function ipv4Parts(address: string): number[] | undefined {
  const parts = address.split('.').map(Number)
  return parts.length === 4 && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255)
    ? parts
    : undefined
}

/**
 * Addresses a server-side fetch must never reach: loopback, private networks,
 * link-local (cloud metadata), CGNAT, multicast and reserved ranges.
 */
export function isPrivateAddress(address: string): boolean {
  const v4 = ipv4Parts(address)
  if (v4) {
    const [a, b] = v4 as [number, number, number, number]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    )
  }
  const v6 = address.toLowerCase().replace(/^\[|\]$/g, '')
  if (v6 === '::' || v6 === '::1') return true
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6)
  if (mapped) return isPrivateAddress(mapped[1]!)
  // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast, 64:ff9b::/96 NAT64.
  return /^(f[cd]|fe[89ab]|ff)/.test(v6) || v6.startsWith('64:ff9b:') || v6.startsWith('::ffff:')
}

/** DNS lookup that refuses names resolving to a private address (checked on the address used). */
function publicLookup(
  hostname: string,
  options: { all?: boolean; family?: number },
  callback: (...args: any[]) => void,
): void {
  dnsLookup(hostname, { all: true, family: options.family ?? 0 }, (err, addresses) => {
    if (err) return callback(err)
    const list = addresses as LookupAddress[]
    if (list.length === 0 || list.some((entry) => isPrivateAddress(entry.address))) {
      return callback(new Error(`${hostname} resolves to a private address`))
    }
    if (options.all) return callback(null, list)
    callback(null, list[0]!.address, list[0]!.family)
  })
}

export interface IFetchedClientMetadata {
  document: unknown
  /** Seconds the response may be cached, from `Cache-Control: max-age`. */
  maxAge?: number
}

/**
 * Downloads Client ID Metadata Documents for the team's authorization server.
 * The URL comes from whoever starts an authorization, so: https only, no
 * redirects, no private or loopback addresses (checked on the resolved IP the
 * connection uses), at most 64 KB and 5 seconds. Register your own instance to
 * replace it (tests do).
 */
@singleton()
export class ClientMetadataFetcher {
  fetch(url: URL): Promise<IFetchedClientMetadata> {
    if (url.protocol !== 'https:') return Promise.reject(new Error('client_id must be https'))
    if (isIP(url.hostname.replace(/^\[|\]$/g, '')) && isPrivateAddress(url.hostname)) {
      return Promise.reject(new Error('client_id points to a private address'))
    }
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          lookup: publicLookup as any,
          timeout: TIMEOUT_MS,
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume()
            reject(new Error(`client metadata answered ${res.statusCode}`))
            return
          }
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > MAX_BYTES) {
              req.destroy(new Error('client metadata is too large'))
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => {
            try {
              const document = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              const maxAge = /max-age=(\d+)/.exec(String(res.headers['cache-control'] ?? ''))
              resolve({ document, maxAge: maxAge ? Number(maxAge[1]) : undefined })
            } catch {
              reject(new Error('client metadata is not JSON'))
            }
          })
          res.on('error', reject)
        },
      )
      req.on('timeout', () => req.destroy(new Error('client metadata timed out')))
      req.on('error', reject)
      req.end()
    })
  }
}
