import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { container, Container } from '@/core/injection'
import { description, DescriptionMetadataStore } from '@/core/description'
import { isEmail, isUrl, matches, validateAndTransform } from '@/core/validation'
import { elicitationSchema } from '@/feature/mcp/McpInput'
import { tools } from './@tools'
import { ToolInvoker } from './ToolInvoker'
import { ToolMetadataStore } from './ToolMetadataStore'

class Brand {
  @matches(/^#[0-9a-f]{6}$/, 'a hex color, like #1f6feb') @description('Main color') color!: string
  @matches(/^[a-z]+$/i) @description('Code') code!: string
  @isEmail() @description('Contact email') email!: string
  @isUrl() @description('Website') site!: string
  @isUrl({ protocols: ['https', 'mailto'] }) @description('Button link') link!: string
}

const valid = {
  color: '#1f6feb',
  code: 'AbC',
  email: 'ana@acme.co',
  site: 'http://acme.co/path?q=1',
  link: 'mailto:ventas@acme.co',
}

function errors(data: Record<string, unknown>) {
  const result = validateAndTransform({ ...valid, ...data } as any, Brand)
  return Object.fromEntries(
    Object.entries(result.error?.properties ?? {}).map(([k, v]) => [k, (v as any)[0].description]),
  )
}

describe('format validators', () => {
  test('valid values pass untouched', () => {
    const result = validateAndTransform(valid as any, Brand)
    assert.equal(result.error, undefined, JSON.stringify(result.error))
    assert.deepEqual({ ...result.value }, valid)
  })

  test('@matches says what is expected, in its own words', () => {
    assert.deepEqual(errors({ color: 'blue' }), { color: 'a hex color, like #1f6feb' })
    assert.deepEqual(errors({ code: 'ab1' }), { code: 'must match /^[a-z]+$/i' })
    assert.deepEqual(errors({ color: 42 }), { color: 'string value is required' })
  })

  test('@isEmail and @isUrl refuse what is not one', () => {
    for (const email of ['ana', 'ana@acme', 'ana @acme.co', '@acme.co', 'ana@.co']) {
      assert.deepEqual(
        errors({ email }),
        { email: 'must be an email address, like ana@example.com' },
        email,
      )
    }
    for (const site of ['acme.co', 'javascript:alert(1)', 'ftp://acme.co', 'http://acme .co']) {
      assert.deepEqual(errors({ site }), { site: 'must be a URL (https:, http:)' }, site)
    }
    assert.deepEqual(errors({ link: 'http://acme.co' }), {
      link: 'must be a URL (https:, mailto:)',
    })
  })
})

@tools()
class BrandTools {
  @description('Save the brand')
  saveBrand(args: Brand) {
    return args.color
  }
}

test('they are string types by themselves, with pattern and format in the schema', () => {
  const tool = new ToolInvoker(
    [BrandTools],
    container as unknown as Container,
    container.resolve(ToolMetadataStore),
    container.resolve(DescriptionMetadataStore),
    {},
  )
    .schema()
    .find((t) => t.name === 'saveBrand')!
  const schema = Object.fromEntries(tool.parameters.map((p) => [p.name, p.schema]))
  assert.equal(schema.color!.type, 'string')
  assert.equal(schema.color!.pattern, '^#[0-9a-f]{6}$')
  assert.equal(schema.code!.pattern, undefined, 'an /i pattern cannot be said in JSON Schema')
  assert.equal(schema.email!.format, 'email')
  assert.equal(schema.site!.format, 'uri')
})

test('an elicitation form gets the format but no pattern', () => {
  const form = elicitationSchema(Brand)
  assert.equal(form.properties.email!.format, 'email')
  assert.equal('pattern' in form.properties.color!, false)
})
