import { IValidationResult } from '@/core/validation'

export interface IValidateMatchesOptions {
  pattern: RegExp
  /** What the sender reads when the value does not match: say what is expected. */
  message?: string
}

export function validateMatches(
  value: any,
  options: IValidateMatchesOptions,
): IValidationResult<string> {
  if (typeof value !== 'string') {
    return { error: { description: 'string value is required' } }
  }
  options.pattern.lastIndex = 0 // a /g or /y pattern keeps state between tests
  if (!options.pattern.test(value)) {
    return { error: { description: options.message ?? `must match ${options.pattern}` } }
  }
  return { value }
}
