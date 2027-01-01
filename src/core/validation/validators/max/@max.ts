import { container } from '@/core/injection'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'
import { warnIfText } from '../warnIfText'
import { validateMax } from './validateMax'

/** A number of at most `limit`. For the length of a text, `@maxLength`. */
export function max(limit: any) {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    warnIfText('@max', target, propertyName, `@maxLength(${limit})`)
    const store = container.resolve(ValidationMetadataStore)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateMax,
      validatorOptions: { limit },
    })
  }
}
