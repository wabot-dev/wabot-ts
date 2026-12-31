---
name: wabot-validation
description: Use when defining request DTOs, mindset module argument classes, or any class that must be validated and transformed by Wabot — including REST/socket inputs and tool function parameters. Covers the validator decorators (@isString, @isNumber, @isBoolean, @isDate, @isIn, @isEmail, @isUrl, @matches, @isSecret, @isNotEmpty, @isPresent, @isRecord, @isOptional, @isModel, @isArray, @isOneOf for discriminated unions, @min and @max for numbers, @maxLength for texts), lists of models, field defaults (optional fields), args classes that extend others, @description, validateAndTransform, and Mapper.
---

# Validation, description, mapping

Wabot validates request shapes through decorator-driven metadata. The same metadata feeds:

- REST endpoint argument binding (`@onPost`, etc.).
- Socket event payloads (`@onSocketEvent`).
- Mindset tool function parameters (the LLM sees the validator type and the `@description`).
- `Async.runCommand` / `Async.scheduleCommand` payloads (validated against the `@command` class).

## Field validators

All decorators are exported from `@wabot-dev/framework`. Apply them to public class fields.

| Decorator                              | Effect                                                                                                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@isString()`                          | Value must be `string`                                                                                                                                   |
| `@isNumber()`                          | Value must be `number`                                                                                                                                   |
| `@isBoolean()`                         | Value must be `boolean`                                                                                                                                  |
| `@isDate()`                            | An instant: a `Date`, an ISO 8601 string or epoch ms; the field gets a `Date` (see below)                                                                |
| `@isIn([...values])`                   | Value must be one of the listed literals; when they share one type, that is the field's type too                                                         |
| `@isEmail()`                           | An email address; a string type by itself (`format: email`)                                                                                              |
| `@isUrl({ protocols? })`               | An absolute URL, `https`/`http` unless `protocols` says otherwise; a string type by itself (`format: uri`)                                               |
| `@isSecret()`                          | A password, a key, a token: comes as text, the field gets a `Secret` that nothing prints (`format: password`). Read it with `.reveal()`; see `wabot-ops` |
| `@matches(regex, message?)`            | A string matching `regex`; `message` is what the sender reads when it does not (`pattern` in JSON Schema)                                                |
| `@isNotEmpty()`                        | String must be non-empty after trim                                                                                                                      |
| `@isPresent()`                         | Field must be present (not `undefined`)                                                                                                                  |
| `@isRecord(keyType, valueType)`        | Plain object with typed keys/values; `keyType: 'number' \| 'string'`, `valueType: 'number' \| 'string' \| 'boolean'`                                     |
| `@isOptional()`                        | Skip remaining validators when the value is null/undefined                                                                                               |
| `@isModel(OtherClass)`                 | Nested model validated against `OtherClass`                                                                                                              |
| `@isArray({ minLength?, maxLength? })` | Field must be an array; the validators below it apply to each item                                                                                       |
| `@isOneOf(key, { kind: Class, … })`    | One of several shapes, told apart by `key` (see below)                                                                                                   |
| `@min(n)`                              | Number of at least `n`                                                                                                                                   |
| `@max(n)`                              | Number of at most `n`. It does not limit the length of a text: that is `@maxLength`                                                                      |
| `@maxLength(n)`                        | A text of up to `n` characters; a string type by itself (`maxLength` in JSON Schema)                                                                     |

Validators chain top-to-bottom. Put `@isOptional()` **above** the type validator if the field is optional.

`@isDate()` takes **instants**. Any offset names the same instant (`2026-12-05T20:00Z` = `2026-12-05T15:00-05:00`), so the offset never matters. A value without an offset is still accepted. A time like `2026-12-05T15:00` is read in the server's time zone, and a day alone like `2026-12-31` as midnight UTC. Either way the field is logged once with a `wabot:validation` warning, because the instant depends on where the app runs. When you see it, have the sender (an agent, a client) include the offset. If the field was never an instant (an expected close date, a birthday), make it a calendar day, a `YYYY-MM-DD` string: the same day for everyone.

```typescript
import {
  description,
  isIn,
  isNotEmpty,
  isNumber,
  isOptional,
  isString,
  max,
  min,
} from '@wabot-dev/framework'

export class ListGamesRequest {
  @isString()
  @isIn(['backlog', 'playing', 'finished', 'abandoned'])
  @description('Filter by status')
  status: 'backlog' | 'playing' | 'finished' | 'abandoned' = 'backlog'

  @isNumber()
  @min(1)
  @max(20)
  @description('Maximum number of games to return')
  limit: number = 5

  @isOptional()
  @isString()
  cursor?: string
}
```

A field with an initializer (`limit: number = 5`) is optional: when the input leaves it out (or sends `null`), it takes that value. Schemas list it as not required, with its `default`. A value that is given is still validated. `@isOptional()` is for a field that may be absent with no value at all.

### Lists and nested models

The validators below `@isArray()` apply to each item, so a list of models is `@isArray()` with `@isModel(Class)` under it:

```typescript
export class PipelineDto {
  @isString() @description('Stage') stage!: string

  @isArray()
  @isModel(DealDto)
  @description('The deals in this stage')
  deals!: DealDto[]
}
```

### One of several shapes — `@isOneOf`

For a value that can take several shapes, each with its own fields, use one class per shape. A key tells them apart (a discriminated union):

```typescript
class HeadingBlock {
  @isString() @description('The title') text!: string
}

class ImageBlock {
  @isUrl() @description('Image URL') src!: string
  @isOptional() @isString() @description('Alternative text') alt?: string
}

export class EmailArgs {
  @isArray()
  @isOneOf('type', { heading: HeadingBlock, image: ImageBlock })
  @description('The blocks, in order')
  blocks!: (HeadingBlock | ImageBlock)[]
}
```

`{ type: 'image', src: '…' }` comes back as an `ImageBlock` with `type` set, so check it with `block instanceof ImageBlock` or by `block.type`. An unknown `type` is refused at `blocks[1].type`, a missing field at `blocks[0].text`, and fields of another shape are not kept. In JSON Schema it is `anyOf`, one object per shape with `type` fixed to its name. The shape classes need not declare the key. A shape cannot contain itself (a column with blocks inside): a model cannot refer to its own class.

### Args that extend other args

`UpdateContactArgs extends CreateContactArgs` inherits the parent's validators and descriptions. A property declared again in the subclass replaces the parent's, validators and description together, so declare it whole: `@isOptional() @isString() @description('New name') declare name: string`.

## `@description`

`@description('...')` annotates a field or method. Two roles:

1. On a request-class field: it becomes the LLM-facing parameter description for mindset tool functions.
2. On a `@tools()` (formerly `@mindsetModule()`) method: it becomes the tool's description (without it the function is not exposed as a tool).

Mindset module functions **must** have a single request-object parameter (or no parameter), and every property of that request class must have both a type validator (e.g. `@isString()`, or `@isIn`, `@isEmail`, `@isUrl`, `@matches` alone) and a `@description(...)`. The framework throws at boot otherwise, naming the tool, method, args class and property (`ContactTools.updateContact(UpdateContactArgs): 'phone' has validators but no @description`).

## `validateAndTransform`

```typescript
import { validateAndTransform } from '@wabot-dev/framework'

const { value, error } = validateAndTransform(rawInput, ListGamesRequest)
if (error) {
  // error.description + error.properties (per-field errors)
}
```

Use this when you receive a payload outside a framework-managed boundary (e.g. a manually parsed file or queue message). Inside a REST/socket controller or a command handler the framework already validates the parameter for you.

## `Mapper`

`Mapper` is an injectable utility that combines deep-copy + `validateAndTransform`. It is useful when you need to convert a database row, a remote response, or a Storable into a typed model and you want a hard failure on shape mismatch (it throws `CustomError` with `httpCode: 500`).

```typescript
import { container, Mapper } from '@wabot-dev/framework'

const mapper = container.resolve(Mapper)
const game: GameDto = mapper.map(rawRow, GameDto)
```

`Mapper.map(data, ctor)` will:

- Deep-copy `data` (Storables and entities → their stored data, every `Date` → epoch ms).
- Run all validators on the target class. A property with `@isDate()` turns that ms (or an ISO string) back into a `Date`; one with `@isNumber()` keeps the ms.
- Return a typed instance, or throw.

So an entity — whose dates are stored as epoch ms (see `wabot-persistence`) — maps straight to a DTO with `Date` properties. Don't convert the dates yourself:

```typescript
interface ITaskData extends IEntityData {
  title: string
  dueAt?: number // epoch ms, as stored
}

class Task extends Entity<ITaskData> {
  get title() {
    return this.data.title
  }
  get dueAt() {
    return this.data.dueAt
  }
}

class TaskDto {
  @isString() title!: string
  @isOptional() @isDate() dueAt?: Date // a Date here, an ISO string in JSON responses
  @isDate() createdAt!: Date
}

const dto = mapper.map(task, TaskDto)
dto.dueAt instanceof Date // true
```

The values come from the entity's stored data, but TypeScript checks the call against its public getters: give the entity a getter for each DTO property (`id` and `createdAt` come with `Entity`). To add fields the entity does not have, map an object built from its getters — the ms still become `Date`s: `mapper.map({ title: task.title, dueAt: task.dueAt, createdAt: task.createdAt, assignee: email }, TaskWithAssigneeDto)`.

## Rules

- Every public DTO/Request field needs at least one type validator. Without it, the framework can't introspect the type at runtime (TypeScript types are erased).
- Always pair `@description` with a type validator on mindset module request fields.
- Prefer field defaults over `@isOptional()` when you have a sensible default: the field is optional and takes it. Reserve `@isOptional()` for fields that may genuinely be absent.
- A type used only in a decorated property's type annotation (an interface, a type alias) is imported with `import type`. With `isolatedModules` and decorator metadata, a plain import of a type fails with TS1272.
- Don't subclass `RestRequest` unless you want the raw Express `Request` injected into the endpoint — see `wabot-rest`.

## Testing

`assertValid(Model, data)`, `assertInvalid(Model, data, { path? })` and `validateFixture(Model, data)` from `@wabot-dev/framework/testing` test decorated models directly, with issues flattened to `{ path: 'items[0].name', message }`. See the `wabot-testing` skill.
