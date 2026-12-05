import { IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import { IModelValidationError, IValidationResult } from '../../core/contracts'
import { validateModel } from '../../core/validateModel'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'

export interface IValidateIsOneOfOptions {
  /** The property that says which shape a value has (`type`). */
  key: string
  /** Its value → the class of that shape: `{ heading: HeadingBlock, text: TextBlock }`. */
  variants: Record<string, IConstructor<any>>
}

/**
 * The value is one of several shapes, told apart by `options.key`: it is
 * validated as the class its key names, and comes back as an instance of it,
 * with the key set.
 */
export function validateIsOneOf(
  value: any,
  options: IValidateIsOneOfOptions,
): IValidationResult<any> {
  const { key, variants } = options
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { error: { description: 'Invalid object' } }
  }
  const kinds = Object.keys(variants)
  const kind = value[key]
  const variant =
    typeof kind === 'string' && Object.hasOwn(variants, kind) ? variants[kind] : undefined
  if (!variant) {
    return {
      error: {
        description: 'Invalid properties',
        properties: {
          [key]: [
            { description: `must be one of: ${kinds.map((k) => JSON.stringify(k)).join(', ')}` },
          ],
        },
      } as IModelValidationError,
    }
  }
  const info = container.resolve(ValidationMetadataStore).getModelValidatorsInfo(variant)
  const result = validateModel(value, info)
  if (result.error) return result
  ;(result.value as any)[key] = kind
  return result
}
