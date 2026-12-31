import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Whether Meta signed the body with this app secret: `X-Hub-Signature-256`
 * carries `sha256=` and the HMAC-SHA256 of the raw body.
 */
export function verifyMetaSignature(
  rawBody: Buffer,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (!header?.startsWith('sha256=')) return false
  const provided = Buffer.from(header.slice('sha256='.length), 'hex')
  const expected = createHmac('sha256', appSecret).update(rawBody).digest()
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}
