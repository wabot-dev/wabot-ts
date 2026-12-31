import { IValidationResult } from '@/core/validation'

export interface IValidateMaxLengthOptions {
  limit: number
}

export function validateMaxLength(
  value: any,
  options: IValidateMaxLengthOptions,
): IValidationResult<string> {
  if (typeof value !== 'string') {
    return { error: { description: 'string value is required' } }
  }
  if (value.length > options.limit && characters(value) > options.limit) {
    return { error: { description: `must have at most ${options.limit} characters` } }
  }
  return { value }
}

/** As JSON Schema counts them: an emoji is one, though its `length` is two. */
function characters(value: string): number {
  let count = 0
  for (const _ of value) count++
  return count
}
