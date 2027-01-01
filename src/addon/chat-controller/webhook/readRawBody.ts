import { IncomingMessage } from 'node:http'
import { CustomError } from '@/core/error'

/** What a webhook of the providers brings is far smaller. */
const MAX_BODY_BYTES = 4 * 1024 * 1024

/**
 * The body as it arrived, which is what a webhook's signature covers. Decoded
 * once complete: a letter with an accent may come split between two chunks.
 * Nobody knows yet who sends it, so a big one is refused (413) without keeping it.
 */
export async function readRawBody(req: IncomingMessage): Promise<string> {
  if (Number(req.headers?.['content-length']) > MAX_BODY_BYTES) throw tooBig()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const bytes: Buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += bytes.length
    if (size > MAX_BODY_BYTES) throw tooBig()
    chunks.push(bytes)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function tooBig(): CustomError {
  return new CustomError({ httpCode: 413, message: 'The body is too big' })
}
