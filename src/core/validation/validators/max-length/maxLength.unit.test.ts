import assert from 'node:assert/strict'
import test from 'node:test'

import { DescriptionMetadataStore } from '@/core/description'
import { container } from '@/core/injection'
import { Logger } from '@/core/logger'
import {
  isArray,
  isNotEmpty,
  isNumber,
  isOptional,
  isString,
  max,
  maxLength,
  min,
  modelInfo,
  validateAndTransform,
} from '@/core/validation'
import { buildModelSchema } from '@/feature/tool'

class Assistant {
  @isNotEmpty() @maxLength(5) name!: string
  @isOptional() @maxLength(3) nick?: string
  @isArray({ maxLength: 2 }) @maxLength(4) tags: string[] = []
  @isNumber() @min(1) @max(9) level: number = 1
  @min(1) @max(9) @isNumber() order: number = 1
}

function errors(data: Record<string, unknown>) {
  const { error } = validateAndTransform({ name: 'Lola', ...data } as any, Assistant)
  return Object.keys(error?.properties ?? {})
}

test('@maxLength limits the length of a text', () => {
  assert.deepEqual(errors({ name: 'Lolas', nick: 'abc' }), [])
  assert.deepEqual(errors({ name: 'Lolita' }), ['name'])
  assert.deepEqual(errors({ name: '' }), ['name'])
  assert.deepEqual(errors({ name: 12345 }), ['name'])
  assert.deepEqual(errors({ name: '99999' }), [], 'it counts characters, not the number')
  const { error } = validateAndTransform({ name: 'Lolita' } as any, Assistant)
  assert.match(JSON.stringify(error), /must have at most 5 characters/)
})

test('it applies to each text of a list', () => {
  assert.deepEqual(errors({ tags: ['uno', 'dos'] }), [])
  assert.deepEqual(errors({ tags: ['larga'] }), ['tags'])
})

test('an emoji is one character, as in JSON Schema', () => {
  assert.deepEqual(errors({ name: '👋👋👋👋👋' }), [])
  assert.deepEqual(errors({ name: '👋👋👋👋👋👋' }), ['name'])
})

test('the schema says it, and @min and @max only for numbers', () => {
  const { properties } = buildModelSchema(modelInfo(Assistant), {
    descriptionStore: container.resolve(DescriptionMetadataStore),
  })
  assert.deepEqual(properties.name, { type: 'string', maxLength: 5, minLength: 1 })
  assert.deepEqual(properties.tags!.items, { type: 'string', maxLength: 4 })
  assert.equal(properties.level!.minimum, 1)
  assert.equal(properties.level!.maximum, 9)
  assert.deepEqual([properties.order!.minimum, properties.order!.maximum], [1, 9])
})

function warningsOf(work: () => void): string[] {
  const warnings: string[] = []
  const previous = Logger.getMonitor()
  Logger.setMonitor({
    captureError() {},
    captureMessage: (message) => void warnings.push(message),
  })
  try {
    work()
  } finally {
    Logger.setMonitor(previous!)
  }
  return warnings
}

test('@max on a list of texts warns once, when its schema is made', () => {
  class Order {
    @isArray() @isString() @max(3) items!: string[]
    @isArray() @isNumber() @max(3) sizes!: number[]
    @isArray({ maxLength: 3 }) @isString() tags!: string[]
  }
  const descriptionStore = container.resolve(DescriptionMetadataStore)
  const warnings = warningsOf(() => {
    for (let i = 0; i < 2; i++) buildModelSchema(modelInfo(Order), { descriptionStore })
  })
  assert.equal(warnings.length, 1, warnings.join('|'))
  assert.match(warnings[0]!, /^Order\.items .*@isArray\({ minLength, maxLength }\)/)
})

test('@max on a text warns that it does not limit it', () => {
  const warnings = warningsOf(() => {
    class Wrong {
      @max(10) name!: string
      @max(10) size!: number
    }
    assert.ok(Wrong)
  })
  assert.equal(warnings.length, 1, warnings.join('|'))
  assert.match(warnings[0]!, /^Wrong\.name .*@maxLength\(10\)/)
})
