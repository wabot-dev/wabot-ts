import assert from 'node:assert/strict'
import test, { after, before, describe } from 'node:test'

import { Logger, type IErrorMonitor } from '@/core/logger'
import { isArray, isDate, isOptional, validateAndTransform } from '@/core/validation'

const warnings: string[] = []
const monitor: IErrorMonitor = {
  captureError() {},
  captureMessage(message, context) {
    if (context.level === 'warning') warnings.push(message)
  },
}
let previous: IErrorMonitor | null = null
before(() => {
  previous = Logger.getMonitor()
  Logger.setMonitor(monitor)
})
after(() => {
  if (previous) Logger.setMonitor(previous)
})

class Meeting {
  @isDate() startsAt!: Date
  @isOptional() @isDate() endsAt?: Date
  @isArray() @isDate() reminders!: Date[]
}

function validate(data: Record<string, unknown>) {
  warnings.length = 0
  const result = validateAndTransform({ reminders: [], ...data } as any, Meeting)
  assert.equal(result.error, undefined, JSON.stringify(result.error))
  return result.value!
}

describe('@isDate takes instants', () => {
  test('an instant with any offset, or in ms, is the same instant and says nothing', () => {
    for (const startsAt of [
      '2026-12-05T20:00:00Z',
      '2026-12-05T15:00:00-05:00',
      '2026-12-05T15:00-0500',
      Date.parse('2026-12-05T20:00:00Z'),
      new Date('2026-12-05T20:00:00Z'),
    ]) {
      assert.equal(validate({ startsAt }).startsAt.toISOString(), '2026-12-05T20:00:00.000Z')
      assert.deepEqual(warnings, [], String(startsAt))
    }
  })

  test('a time without an offset is still accepted, with a warning naming the field', () => {
    const value = validate({ startsAt: '2026-12-05T15:00' })
    assert.equal(value.startsAt.getTime(), new Date('2026-12-05T15:00').getTime(), 'unchanged')
    assert.equal(warnings.length, 1)
    assert.match(
      warnings[0]!,
      /^Meeting\.startsAt got "2026-12-05T15:00", a time without an offset/,
    )
    assert.match(warnings[0]!, /server's time zone \(.+\)/)
  })

  test('a day alone is accepted as midnight UTC, with a warning that points to a calendar day', () => {
    const value = validate({ startsAt: '2026-12-05T20:00:00Z', endsAt: '2026-12-31' })
    assert.equal(value.endsAt!.toISOString(), '2026-12-31T00:00:00.000Z')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /^Meeting\.endsAt got "2026-12-31", a day without a time/)
    assert.match(warnings[0]!, /YYYY-MM-DD string field/)
  })

  test('once per field: the log does not fill up with it', () => {
    validate({ startsAt: '2026-12-06T09:30' })
    assert.deepEqual(warnings, [], 'startsAt was already said')
    validate({ startsAt: '2026-12-05T20:00:00Z', reminders: ['2026-12-05T14:00'] })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /^Meeting\.reminders got/)
  })
})
