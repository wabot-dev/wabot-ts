import { container } from '@/core/injection'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'
import { validateMaxLength } from './validateMaxLength'

/**
 * A text of up to `limit` characters: `@maxLength(60) name!: string`. It is a
 * string type by itself. For numbers use `@max`, and for lists
 * `@isArray({ maxLength })`.
 */
export function maxLength(limit: number) {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    const store = container.resolve(ValidationMetadataStore)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateMaxLength,
      validatorOptions: { limit },
      typeDescriptor: 'string',
    })
  }
}
