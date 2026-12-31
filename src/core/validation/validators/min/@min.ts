import { container } from '@/core/injection'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'
import { warnIfText } from '../warnIfText'
import { validateMin } from './validateMin'

/** A number of at least `limit`. */
export function min(limit: any) {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    warnIfText('@min', target, propertyName, '@isNotEmpty() or @matches()')
    const store = container.resolve(ValidationMetadataStore)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateMin,
      validatorOptions: { limit },
    })
  }
}
