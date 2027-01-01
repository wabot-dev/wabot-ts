import { request } from 'node:https'
import { isIP } from 'node:net'

import { singleton } from '@/core/injection'
import { isPrivateAddress, publicLookup } from '@/core/net'

export { isPrivateAddress }

const MAX_BYTES = 64 * 1024
const TIMEOUT_MS = 5000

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
