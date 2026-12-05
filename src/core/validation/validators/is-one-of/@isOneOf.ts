import { IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import { ValidationMetadataStore } from '../../metadata/ValidationMetadataStore'
import { validateIsOneOf } from './validateIsOneOf'

/**
 * A value with one of several shapes, told apart by a key (a discriminated
 * union). Each shape is its own class, with only its own fields:
 *
 * ```ts
 * class HeadingBlock { @isString() @description('The title') text!: string }
 * class ImageBlock { @isUrl() @description('Image URL') src!: string }
 *
 * class Email {
 *   @isArray()
 *   @isOneOf('type', { heading: HeadingBlock, image: ImageBlock })
 *   @description('The blocks, in order')
 *   blocks!: (HeadingBlock | ImageBlock)[]
 * }
 * ```
 *
 * `{ type: 'image', src: '…' }` comes back as an `ImageBlock` with `type`
 * set. An unknown `type` is refused, and fields of another shape are not kept. In JSON
 * Schema it is `anyOf`, one object per shape, each with `type` fixed to its
 * name. The classes need not declare the key.
 */
export function isOneOf(key: string, variants: Record<string, IConstructor<any>>) {
  return function (target: object, propertyKey: string | symbol) {
    const propertyName = propertyKey.toString()
    const store = container.resolve(ValidationMetadataStore)
    store.saveValidatorMetadata({
      modelConstructor: target.constructor as any,
      propertyName,
      validator: validateIsOneOf,
      validatorOptions: { key, variants },
      typeDescriptor: 'object',
    })
  }
}
