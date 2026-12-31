import { container } from '@/core/injection'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'
import { validateIsSecret } from './validateIsSecret'

/**
 * A password, an API key, a token: it comes as text and the field gets a
 * `Secret`, which nothing prints. JSON Schema `format: password`, so a form
 * hides it.
 */
export function isSecret() {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    const store = container.resolve(ValidationMetadataStore)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateIsSecret,
      typeDescriptor: 'string',
    })
  }
}
