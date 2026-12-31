import { IncomingMessage } from 'node:http'

/**
 * The body as it arrived, which is what a webhook's signature covers. Decoded
 * once complete: a letter with an accent may come split between two chunks.
 */
export async function readRawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
