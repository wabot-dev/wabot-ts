import { container } from '@/core/injection'
import { IValidateIsInOptions, validateIsIn } from './validateIsIn'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'

/**
 * The value must be one of `values`. When they all have one type (all
 * strings, all numbers or all booleans), that is the property's type too, and
 * no `@isString()` / `@isNumber()` / `@isBoolean()` is needed next to it.
 */
export function isIn(values: IValidateIsInOptions['values']) {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    const store = container.resolve(ValidationMetadataStore)
    const typeDescriptor = sharedType(values)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateIsIn,
      validatorOptions: { values },
      ...(typeDescriptor ? { typeDescriptor } : {}),
    })
  }
}

function sharedType(values: IValidateIsInOptions['values']): string | undefined {
  const types = new Set(values.filter((value) => value != null).map((value) => typeof value))
  const [type] = types
  return types.size === 1 && (type === 'string' || type === 'number' || type === 'boolean')
    ? type
    : undefined
}
