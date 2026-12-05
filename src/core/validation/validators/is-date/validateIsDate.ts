import { Logger } from '@/core/logger'
import { IValidationResult } from '@/core/validation'

export interface IValidateIsDateOptions {
  /** `Model.property`, named in the warning about a time without an offset. */
  field?: string
}

const logger = new Logger('wabot:validation')
const warned = new Set<string>()

const DAY_ONLY = /^\d{4}-\d\d-\d\d$/
const NO_OFFSET = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/

export function validateIsDate(
  value: any,
  options?: IValidateIsDateOptions,
): IValidationResult<Date> {
  const _value = new Date(value)
  const time = _value.getTime()
  if (
    (typeof value !== 'number' && typeof value !== 'string' && !(value instanceof Date)) ||
    isNaN(time) ||
    time < 0
  ) {
    return {
      error: { description: `Date value is not valid` },
    }
  }
  if (typeof value === 'string') warnIfAmbiguous(value.trim(), options?.field)
  return {
    value: _value,
  }
}

/**
 * `@isDate` takes instants. A time without an offset is accepted, read in the
 * server's time zone, and a day alone as midnight UTC: the instant then
 * depends on where the app runs. Said once per field, for whoever sends it to
 * fix it, or for the field to be a calendar day.
 */
function warnIfAmbiguous(value: string, field = 'A date field'): void {
  const day = DAY_ONLY.test(value)
  if (!day && !NO_OFFSET.test(value)) return
  if (warned.has(field)) return
  warned.add(field)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  logger.warn(
    day
      ? `${field} got "${value}", a day without a time: @isDate read it as midnight UTC. ` +
          '@isDate takes instants, sent with an offset (Z, -05:00); a calendar day goes in a ' +
          'YYYY-MM-DD string field. (Said once per field.)'
      : `${field} got "${value}", a time without an offset: @isDate read it in the server's ` +
          `time zone (${zone}), so the instant depends on where the app runs. @isDate takes ` +
          'instants, sent with an offset (Z, -05:00). (Said once per field.)',
  )
}
