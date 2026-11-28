import { IValidationResult } from '@/core/validation'

export interface IValidateIsInOptions {
  values: readonly (number | string | boolean | null)[]
}

export function validateIsIn(value: any, options: IValidateIsInOptions): IValidationResult<any> {
  if (!options.values.includes(value)) {
    return {
      error: {
        description: `must be one of: ${options.values.map((v) => JSON.stringify(v)).join(', ')}`,
      },
    }
  }

  return {
    value,
  }
}
