import { container } from '@/core/injection'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'
import { validateIsEmail } from './validateIsEmail'

/** An email address (`ana@example.com`). A string type by itself; JSON Schema `format: email`. */
export function isEmail() {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    const store = container.resolve(ValidationMetadataStore)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateIsEmail,
      typeDescriptor: 'string',
    })
  }
}
