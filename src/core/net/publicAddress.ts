import { lookup as dnsLookup, type LookupAddress } from 'node:dns'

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
export function publicLookup(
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
