import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { container, Container } from '@/core/injection'
import { description, DescriptionMetadataStore } from '@/core/description'
import {
  flattenValidationError,
  isArray,
  isIn,
  isOneOf,
  isOptional,
  isString,
  isUrl,
  validateAndTransform,
} from '@/core/validation'
import { tools } from './@tools'
import { ToolInvoker } from './ToolInvoker'
import { ToolMetadataStore } from './ToolMetadataStore'

class HeadingBlock {
  @isString() @description('The title') text!: string
  @isIn(['left', 'center']) @description('Alignment') align: string = 'left'
}

class ImageBlock {
  @isUrl() @description('Image URL') src!: string
  @isOptional() @isString() @description('Alternative text') alt?: string
}

class Email {
  @isString() @description('Subject') subject!: string

  @isArray()
  @isOneOf('type', { heading: HeadingBlock, image: ImageBlock })
  @description('The blocks, in order')
  blocks!: (HeadingBlock | ImageBlock)[]

  @isOptional()
  @isOneOf('type', { heading: HeadingBlock, image: ImageBlock })
  @description('A block on top')
  banner?: HeadingBlock | ImageBlock
}

function issues(data: unknown) {
  const result = validateAndTransform(data as any, Email)
  return flattenValidationError(result.error).map((i) => `${i.path}: ${i.message}`)
}

describe('@isOneOf', () => {
  test('each value comes back as the class its key names, with the key set', () => {
    const result = validateAndTransform(
      {
        subject: 'Hola',
        blocks: [
          { type: 'heading', text: 'Bienvenida' },
          { type: 'image', src: 'https://acme.co/a.png', text: 'not an image field' },
        ],
        banner: { type: 'image', src: 'https://acme.co/b.png' },
      } as any,
      Email,
    )
    assert.equal(result.error, undefined, JSON.stringify(result.error))
    const [heading, image] = result.value!.blocks
    assert.ok(heading instanceof HeadingBlock)
    assert.deepEqual({ ...heading }, { type: 'heading', text: 'Bienvenida', align: 'left' })
    assert.ok(image instanceof ImageBlock)
    assert.deepEqual({ ...image }, { type: 'image', src: 'https://acme.co/a.png', alt: undefined })
    assert.ok(result.value!.banner instanceof ImageBlock)
  })

  test('an unknown kind, or a shape missing its fields, says where', () => {
    assert.deepEqual(
      issues({
        subject: 'Hola',
        blocks: [{ type: 'heading' }, { type: 'video', src: 'x' }, { src: 'x' }, 'text'],
      }),
      [
        'blocks[0].text: string value is required',
        'blocks[1].type: must be one of: "heading", "image"',
        'blocks[2].type: must be one of: "heading", "image"',
        'blocks[3]: Invalid object',
      ],
    )
  })

  test('in JSON Schema: anyOf, one object per shape with the key fixed', () => {
    @tools()
    class EmailTools {
      @description('Save an email')
      saveEmail(args: Email) {
        return args.subject
      }
    }
    const tool = new ToolInvoker(
      [EmailTools],
      container as unknown as Container,
      container.resolve(ToolMetadataStore),
      container.resolve(DescriptionMetadataStore),
      {},
    )
      .schema()
      .find((t) => t.name === 'saveEmail')!
    const blocks = tool.parameters.find((p) => p.name === 'blocks')!.schema
    assert.equal(blocks.type, 'array')
    assert.deepEqual(blocks.items, {
      type: 'object',
      anyOf: [
        {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['heading'] },
            text: { type: 'string', description: 'The title' },
            align: {
              type: 'string',
              description: 'Alignment',
              enum: ['left', 'center'],
              default: 'left',
            },
          },
          required: ['type', 'text'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['image'] },
            src: { type: 'string', description: 'Image URL', format: 'uri' },
            alt: { type: 'string', description: 'Alternative text' },
          },
          required: ['type', 'src'],
          additionalProperties: false,
        },
      ],
    })
  })

  test('a shape that contains itself fails at startup with its name, not a stack overflow', () => {
    class TextBlock {
      @isString() @description('Text') text!: string
    }
    class ColumnsBlock {
      @isArray()
      @isOneOf('type', { text: TextBlock, columns: ColumnsBlock })
      @description('The blocks in each column')
      blocks!: unknown[]
    }
    @tools()
    class LayoutTools {
      @description('Save a layout')
      saveLayout(args: ColumnsBlock) {
        return args.blocks.length
      }
    }
    const invoker = new ToolInvoker(
      [LayoutTools],
      container as unknown as Container,
      container.resolve(ToolMetadataStore),
      container.resolve(DescriptionMetadataStore),
      {},
    )
    assert.throws(
      () => invoker.schema(),
      /ColumnsBlock contains itself through @isOneOf: a shape cannot contain its own class/,
    )
  })
})
