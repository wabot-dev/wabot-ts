import { Secret } from '@/core/secrets/Secret'
import { IValidationResult } from '@/core/validation'

export function validateIsSecret(value: any): IValidationResult<Secret> {
  if (value instanceof Secret) return { value }
  if (typeof value !== 'string' || value === '') {
    return { error: { description: 'non-empty string value is required' } }
  }
  return { value: new Secret(value) }
}
