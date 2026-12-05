import { container } from '@/core/injection'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'
import { IValidateIsUrlOptions, validateIsUrl } from './validateIsUrl'

/**
 * An absolute URL whose scheme is one of `protocols` (default `https` and
 * `http`: never `javascript:` unless asked). A string type by itself; JSON
 * Schema `format: uri`.
 */
export function isUrl(options?: IValidateIsUrlOptions) {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    const store = container.resolve(ValidationMetadataStore)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateIsUrl,
      validatorOptions: options,
      typeDescriptor: 'string',
    })
  }
}
