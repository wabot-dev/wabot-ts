import { IConstructor } from '@/core/generics'
import {
  flattenValidationError,
  IValidateInputShape,
  IValidationIssue,
  validateAndTransform,
} from '@/core/validation'

export type { IValidationIssue }

export interface IValidationFixtureResult<T> {
  value?: T
  issues: IValidationIssue[]
}

/** Validate data against a decorated model and get flattened issues. */
export function validateFixture<T>(
  modelConstructor: IConstructor<T>,
  data: unknown,
): IValidationFixtureResult<T> {
  const result = validateAndTransform(data as IValidateInputShape<T>, modelConstructor)
  if (result.error) {
    return { issues: flattenValidationError(result.error) }
  }
  return { value: result.value, issues: [] }
}

/** Assert the data is valid for the model; returns the transformed value. */
export function assertValid<T>(modelConstructor: IConstructor<T>, data: unknown): T {
  const { value, issues } = validateFixture(modelConstructor, data)
  if (issues.length > 0) {
    const detail = issues.map((issue) => `  ${issue.path}: ${issue.message}`).join('\n')
    throw new Error(`Expected ${modelConstructor.name} to be valid, but got:\n${detail}`)
  }
  return value as T
}

/** Assert the data is invalid; optionally that a specific path has an issue. */
export function assertInvalid<T>(
  modelConstructor: IConstructor<T>,
  data: unknown,
  options: { path?: string } = {},
): IValidationIssue[] {
  const { issues } = validateFixture(modelConstructor, data)
  if (issues.length === 0) {
    throw new Error(`Expected ${modelConstructor.name} to be invalid, but it passed validation`)
  }
  if (options.path && !issues.some((issue) => issue.path === options.path)) {
    const paths = issues.map((issue) => issue.path).join(', ')
    throw new Error(`Expected an issue at path '${options.path}', but issues were at: ${paths}`)
  }
  return issues
}
