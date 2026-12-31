/** What OpenAI, Anthropic and ElevenLabs answer when who pays has no credit or reached a limit. */
const NO_CREDIT = new Set([
  'insufficient_quota',
  'insufficient_credits',
  'quota_exceeded',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'billing_error',
  'enforced_spend_limit_reached',
])

const REFUSED = 'The provider does not accept the key: it is wrong, or was revoked'

/**
 * Why the key itself does not serve, for its owner to read, or `undefined` if
 * the error is about something else (the provider is down, the model does not
 * exist). It looks for the HTTP status and the codes that providers document.
 */
export function keyProblem(error: unknown): string | undefined {
  for (let depth = 0; depth < 5 && error && typeof error === 'object'; depth++) {
    const { status, codes, cause } = read(error)
    if (status === 402 || codes.some((code) => NO_CREDIT.has(code))) {
      return 'The account of the key has no credit left, or reached its spending limit'
    }
    if (status === 403 || codes.includes('missing_permissions')) {
      return 'The key has no permission for what it is used for'
    }
    if (status === 401 || codes.includes('invalid_api_key')) return REFUSED
    error = cause
  }
  return undefined
}

function read(error: any): { status: unknown; codes: string[]; cause: unknown } {
  // Anthropic's SDK keeps the whole answer: { error: { type, details: { error_code } } }.
  const inner = error.error?.error
  const codes = [error.code, error.type, inner?.type, inner?.details?.error_code]
  return {
    status: error.status ?? error.statusCode,
    codes: codes.filter((code) => typeof code === 'string'),
    cause: error.cause,
  }
}
