import { container } from '@/core/injection'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'
import { validateMatches } from './validateMatches'

/**
 * A string that matches `pattern`: `@matches(/^#[0-9a-f]{6}$/i, 'a hex color, like #1f6feb')`.
 * It is a string type by itself. `message` is what the sender reads when it
 * does not match: say what is expected. The pattern goes to JSON Schema as
 * `pattern` when it has no flags JSON Schema cannot express (`i`, `m`, `s`).
 */
export function matches(pattern: RegExp, message?: string) {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    const store = container.resolve(ValidationMetadataStore)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateMatches,
      validatorOptions: { pattern, message },
      typeDescriptor: 'string',
    })
  }
}
