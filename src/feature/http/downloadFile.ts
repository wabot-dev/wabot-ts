import { type IncomingMessage, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Env } from '@/core/env'
import { container } from '@/core/injection'
import { isPrivateAddress, publicLookup } from '@/core/net'
import { publicUrl } from './publicUrl'

const TIMEOUT_MS = 60_000
const MAX_BYTES = 50 * 1024 * 1024
const MAX_REDIRECTS = 5

/**
 * Download the file of a message. Whoever writes to the bot may have chosen the
 * address, so it cannot be one of the server's own network (a database, the
 * metadata of the cloud), which is checked on the address that each connection
 * uses, also after a redirect. Besides the public ones, it can be the app
 * itself, and the hosts in `WABOT_PRIVATE_FILE_HOSTS`.
 *
 * @internal
 */
export async function downloadFile(
  address: string,
  env: Env = container.resolve(Env),
): Promise<Buffer> {
  let url = new URL(address)
  if (url.protocol === 'data:') return Buffer.from(await (await fetch(url)).arrayBuffer())
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await get(url, env, signal)
    const { statusCode = 0, headers } = response
    if (statusCode === 200) return read(response)
    response.destroy()
    if (statusCode < 300 || statusCode > 399 || !headers.location) {
      throw new Error(`Could not download a file of ${url.hostname}: it answered ${statusCode}`)
    }
    url = new URL(headers.location, url)
  }
  throw new Error(`Could not download a file of ${url.hostname}: too many redirects`)
}

function get(url: URL, env: Env, signal: AbortSignal): Promise<IncomingMessage> {
  const request = { 'http:': httpRequest, 'https:': httpsRequest }[url.protocol]
  if (!request) throw new Error(`A file cannot be downloaded from ${url.protocol}`)
  const isTrusted = isOurs(url, env)
  if (!isTrusted && isIP(bare(url.hostname)) && isPrivateAddress(url.hostname)) {
    throw privateAddress(url.hostname)
  }
  return new Promise((resolve, reject) => {
    const req = request(url, {
      // As it is: nothing here decompresses it.
      headers: { 'Accept-Encoding': 'identity', 'User-Agent': 'wabot' },
      signal,
      ...(isTrusted ? {} : { lookup: publicLookup as any }),
    })
    req.on('response', resolve)
    req.on('error', (error) => {
      reject(/private address/.test(error.message) ? privateAddress(url.hostname) : error)
    })
    req.end()
  })
}

async function read(response: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response) {
    size += chunk.length
    if (size > MAX_BYTES) throw new Error('Could not download a file: it is too big')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function isOurs(url: URL, env: Env): boolean {
  if (url.origin === publicUrl(env)) return true
  const hosts = env.requireString('WABOT_PRIVATE_FILE_HOSTS', { default: '' })
  return hosts
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .includes(bare(url.hostname))
}

function bare(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '')
}

function privateAddress(hostname: string): Error {
  return new Error(
    `A file of a message is in a private address (${hostname}), so it is not downloaded. ` +
      'If it is a server of yours, add it to WABOT_PRIVATE_FILE_HOSTS',
  )
}
