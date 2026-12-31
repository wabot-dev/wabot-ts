import { Logger } from '@/core/logger'

const logger = new Logger('wabot:validation')

/**
 * `@min` and `@max` compare numbers: on a text they let any length pass, which
 * is not what who wrote them expects. Said when the class is loaded.
 */
export function warnIfText(
  decorator: '@min' | '@max',
  target: object,
  property: string,
  instead: string,
): void {
  if (Reflect.getMetadata('design:type', target, property) !== String) return
  logger.warn(
    `${target.constructor.name}.${property} is a text, and ${decorator} compares numbers: ` +
      `it does not limit its length. Use ${instead}`,
  )
}
