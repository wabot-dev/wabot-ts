import { IValidationResult } from '@/core/validation'

// Something@something.tld, without spaces: what a form accepts. Whether the
// mailbox exists is for an email to tell, not a pattern.
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/

export function validateIsEmail(value: any): IValidationResult<string> {
  if (typeof value !== 'string') {
    return { error: { description: 'string value is required' } }
  }
  if (value.length > 254 || !EMAIL.test(value)) {
    return { error: { description: 'must be an email address, like ana@example.com' } }
  }
  return { value }
}
