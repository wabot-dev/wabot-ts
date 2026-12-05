import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { container, Container } from '@/core/injection'
import { description, DescriptionMetadataStore } from '@/core/description'
import { CustomError } from '@/core/error'
import { isIn, isNumber, isOptional, isString, validateAndTransform } from '@/core/validation'
import { tools } from './@tools'
import { resultTextOf, ToolInvoker } from './ToolInvoker'
import { withNote } from './withNote'
import { ToolMetadataStore } from './ToolMetadataStore'

function invoker(...classes: any[]) {
  return new ToolInvoker(
    classes,
    container as unknown as Container,
    container.resolve(ToolMetadataStore),
    container.resolve(DescriptionMetadataStore),
    {},
  )
}

function paramsOf(tool: any, name: string) {
  return invoker(tool)
    .schema()
    .find((t) => t.name === name)!
    .parameters.reduce(
      (all, p) => ({ ...all, [p.name]: { required: p.required, ...p.schema } }),
      {} as Record<string, any>,
    )
}

// ---- inheritance ----

class CreateContactArgs {
  @isString() @description('Full name') name!: string
  @isOptional() @isString() @description('Phone, with country code') phone?: string
}

class UpdateContactArgs extends CreateContactArgs {
  @isString() @description('Contact id') id!: string
  // Declared again: optional here, and its own description.
  @isOptional() @isString() @description('New full name') declare name: string
}

@tools()
class ContactTools {
  @description('Create a contact')
  createContact(args: CreateContactArgs) {
    return args.name
  }

  @description('Change a contact')
  updateContact(args: UpdateContactArgs) {
    return `${args.id}:${args.name ?? '-'}:${args.phone ?? '-'}`
  }
}

describe('args that extend other args', () => {
  test('keep the descriptions of the parent, as they keep its validators', () => {
    const update = paramsOf(ContactTools, 'updateContact')
    assert.deepEqual(Object.keys(update).sort(), ['id', 'name', 'phone'])
    assert.equal(update.phone.description, 'Phone, with country code')
  })

  test('a property declared again in the subclass replaces the parent’s', async () => {
    const update = paramsOf(ContactTools, 'updateContact')
    assert.equal(update.name.required, false)
    assert.equal(update.name.description, 'New full name')
    assert.equal(
      paramsOf(ContactTools, 'createContact').name.required,
      true,
      'the parent is intact',
    )
    const result = await invoker(ContactTools).invoke('updateContact', { id: 'c1', phone: '+57' })
    assert.equal(result.isError, false, JSON.stringify(result))
    assert.equal(result.value, 'c1:-:+57')
  })
})

// ---- startup errors name where ----

class UndescribedArgs {
  @isString() @description('Title') title!: string
  @isString() note!: string
  @isNumber() priority!: number
}

@tools()
class UndescribedTools {
  @description('Make a note')
  makeNote(args: UndescribedArgs) {
    return args.title
  }
}

class UntypedArgs {
  @isOptional() @description('Anything') value?: unknown
}

@tools()
class UntypedTools {
  @description('Take anything')
  take(args: UntypedArgs) {
    return String(args.value)
  }
}

describe('a startup error says where it is', () => {
  test('properties without a description: tool, method, args class and properties', () => {
    assert.throws(
      () => invoker(UndescribedTools).schema(),
      /^Error: UndescribedTools\.makeNote\(UndescribedArgs\): 'note', 'priority' have validators but no @description/,
    )
  })

  test('a property without a type validator: tool, method, args class and property', () => {
    assert.throws(
      () => invoker(UntypedTools).schema(),
      /^Error: UntypedTools\.take\(UntypedArgs\): the property 'value' needs a type validator/,
    )
  })
})

// ---- @isIn alone ----

class PickArgs {
  @isIn(['email', 'call', 'meeting']) @description('How') kind!: string
  @isIn([1, 2, 3]) @description('Priority') priority!: number
}

@tools()
class PickTools {
  @description('Log something')
  log(args: PickArgs) {
    return `${args.kind}:${args.priority}`
  }
}

test('@isIn alone is the type when its values share one', async () => {
  const params = paramsOf(PickTools, 'log')
  assert.equal(params.kind.type, 'string')
  assert.deepEqual(params.kind.enum, ['email', 'call', 'meeting'])
  assert.equal(params.priority.type, 'number')
  const wrong = await invoker(PickTools).invoke('log', { kind: 'fax', priority: 2 })
  assert.equal(wrong.isError, true, 'still checked')
})

// ---- field initializers ----

class CreateDealArgs {
  @isString() @description('Title') title!: string
  @isIn(['lead', 'won', 'lost']) @description('Stage') stage: string = 'lead'
  @isNumber() @description('Probability, 0-100') probability: number = 0
  @isOptional() @isString() @description('Notes') notes: string = ''
}

@tools()
class DealTools {
  @description('Create a deal')
  createDeal(args: CreateDealArgs) {
    return `${args.title}:${args.stage}:${args.probability}`
  }
}

describe('a field with an initializer', () => {
  test('may be left out: it takes the initializer', async () => {
    const result = await invoker(DealTools).invoke('createDeal', { title: 'Acme' })
    assert.equal(result.isError, false, JSON.stringify(result))
    assert.equal(result.value, 'Acme:lead:0')
    const validated = validateAndTransform({ title: 'Acme', stage: null } as any, CreateDealArgs)
    assert.equal(validated.value?.stage, 'lead', 'null is left out too')
    const given = validateAndTransform({ title: 'Acme', stage: 'won' } as any, CreateDealArgs)
    assert.equal(given.value?.stage, 'won')
  })

  test('the value given is still validated', () => {
    const wrong = validateAndTransform({ title: 'Acme', stage: 'maybe' } as any, CreateDealArgs)
    assert.ok(wrong.error?.properties?.stage)
  })

  test('is not required in the schema, and says its default', () => {
    const params = paramsOf(DealTools, 'createDeal')
    assert.equal(params.title.required, true)
    assert.equal(params.stage.required, false)
    assert.equal(params.stage.default, 'lead')
    assert.equal(params.probability.default, 0)
    assert.equal('default' in params.notes, false, 'a blank default says nothing')
  })
})

// ---- a failed call, as an object ----

class TicketArgs {
  @isString() @description('Ticket id') id!: string
}

@tools()
class TicketTools {
  @description('Close a ticket')
  closeTicket(args: TicketArgs) {
    if (args.id === 'gone') {
      throw new CustomError({
        httpCode: 404,
        code: 'TICKET_NOT_FOUND',
        message: `Ticket ${args.id} does not exist`,
        humanMessage: 'Ese ticket no existe',
      })
    }
    throw new Error('connection refused at 10.0.0.3')
  }
}

test('a failed call says why as an object, never the internals', async () => {
  const known = await invoker(TicketTools).invoke('closeTicket', { id: 'gone' })
  assert.equal(known.isError, true)
  assert.deepEqual(known.error, {
    message: 'Ticket gone does not exist',
    code: 'TICKET_NOT_FOUND',
    humanMessage: 'Ese ticket no existe',
  })
  assert.equal(JSON.parse(known.text).message, known.error!.message, 'text is the same error')

  const internal = await invoker(TicketTools).invoke('closeTicket', { id: 't1' })
  assert.deepEqual(internal.error, { message: 'Internal error' })

  const invalid = await invoker(TicketTools).invoke('closeTicket', {})
  assert.equal(invalid.error?.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(
    invalid.error?.issues?.map((issue) => issue.path),
    ['id'],
  )
})

// ---- a note for the model ----

@tools()
class PreviewTools {
  @description('Show the preview')
  showPreview() {
    return withNote({ subject: 'Hola' }, 'The person already sees the preview.')
  }

  @description('Show it from an async mapper')
  showLater() {
    return withNote(Promise.resolve({ subject: 'Hola' }), 'Later.')
  }
}

test('the model reads the result and then the note', async () => {
  const shown = await invoker(PreviewTools).invoke('showPreview', {})
  assert.equal(shown.text, '{"subject":"Hola"}\n\nThe person already sees the preview.')
  assert.equal(shown.note, 'The person already sees the preview.')
  assert.deepEqual(shown.value, { subject: 'Hola' }, 'the value is the result, not the wrapper')
  assert.equal(resultTextOf(shown), '{"subject":"Hola"}')
  assert.equal(await invoker(PreviewTools).call('showPreview', '{}'), shown.text)
  const later = await invoker(PreviewTools).invoke('showLater', {})
  assert.equal(later.text, '{"subject":"Hola"}\n\nLater.', 'a promise given to withNote is awaited')
})
