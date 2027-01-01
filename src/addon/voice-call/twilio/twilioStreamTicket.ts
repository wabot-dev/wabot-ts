import { createHmac, timingSafeEqual } from 'node:crypto'

/** What the webhook says of a call, and the media stream repeats when it starts. */
export interface ITwilioStreamCall {
  callSid?: string
  from?: string
  to?: string
  intent?: string
}

/** Twilio opens the stream as soon as it reads the TwiML. */
const VALID_FOR_MS = 2 * 60 * 1000

/**
 * Proof that a media stream is the one of a call whose webhook Twilio signed.
 * The stream has no signature of its own over what it says of the call, so
 * without this anyone could open one and claim to be any caller. It is signed
 * with the account's token, so any instance of the app can check it.
 */
export function createStreamTicket(
  authToken: string,
  call: ITwilioStreamCall,
  now = Date.now(),
): string {
  const expiresAt = now + VALID_FOR_MS
  return `${expiresAt}.${sign(authToken, call, expiresAt).toString('base64url')}`
}

export function isValidStreamTicket(
  authToken: string,
  ticket: string | undefined,
  call: ITwilioStreamCall,
  now = Date.now(),
): boolean {
  const [, expires, signature] = /^(\d{1,16})\.([\w-]+)$/.exec(ticket ?? '') ?? []
  if (!expires || Number(expires) < now) return false
  const expected = sign(authToken, call, Number(expires))
  const provided = Buffer.from(signature, 'base64url')
  return expected.length === provided.length && timingSafeEqual(expected, provided)
}

function sign(authToken: string, call: ITwilioStreamCall, expiresAt: number): Buffer {
  const { callSid = '', from = '', to = '', intent = '' } = call
  return createHmac('sha256', authToken)
    .update(JSON.stringify(['wabot:twilio-stream', expiresAt, callSid, from, to, intent]))
    .digest()
}
