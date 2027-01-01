import {
  IModelValidatorsInfo,
  IPropertyValidatorInfo,
  IValidateArrayOptionsWithItemsValidators,
  validateArray,
  validateModel,
} from '@/core/validation'
import { validateIsBoolean } from '@/core/validation/validators/is-boolean/validateIsBoolean'
import { validateIsDate } from '@/core/validation/validators/is-date/validateIsDate'
import { validateIsEmail } from '@/core/validation/validators/is-email/validateIsEmail'
import { validateIsUrl } from '@/core/validation/validators/is-url/validateIsUrl'
import { validateMatches } from '@/core/validation/validators/matches/validateMatches'
import {
  IValidateIsOneOfOptions,
  validateIsOneOf,
} from '@/core/validation/validators/is-one-of/validateIsOneOf'
import { ValidationMetadataStore } from '@/core/validation/metadata/ValidationMetadataStore'
import { container } from '@/core/injection'
import { validateIsIn } from '@/core/validation/validators/is-in/validateIsIn'
import { validateIsNotEmpty } from '@/core/validation/validators/is-not-empty/validateIsNotEmpty'
import { validateIsNumber } from '@/core/validation/validators/is-number/validateIsNumber'
import { validateIsSecret } from '@/core/validation/validators/is-secret/validateIsSecret'
import { validateIsRecord } from '@/core/validation/validators/is-record/validateIsRecord'
import { validateIsString } from '@/core/validation/validators/is-string/validateIsString'
import {
  IValidateMaxLengthOptions,
  validateMaxLength,
} from '@/core/validation/validators/max-length/validateMaxLength'
import { validateMax } from '@/core/validation/validators/max/validateMax'
import { validateMin } from '@/core/validation/validators/min/validateMin'
import { DescriptionMetadataStore } from '@/core/description'
import { Logger } from '@/core/logger'
import { IToolParameterSchema } from './IToolSchema'

const logger = new Logger('wabot:validation')

export interface IBuildSchemaDeps {
  descriptionStore: DescriptionMetadataStore
}

export function buildPropertySchema(
  validators: IPropertyValidatorInfo[],
  description: string | undefined,
  deps: IBuildSchemaDeps,
): IToolParameterSchema {
  const schema: IToolParameterSchema = { type: 'string' }
  if (description) schema.description = description

  let typeAssigned = false

  for (const v of validators) {
    const { validator, validatorOptions } = v
    if (validator === validateIsString) {
      schema.type = 'string'
      typeAssigned = true
    } else if (validator === validateIsNumber) {
      schema.type = 'number'
      typeAssigned = true
    } else if (validator === validateIsBoolean) {
      schema.type = 'boolean'
      typeAssigned = true
    } else if (validator === validateIsDate) {
      schema.type = 'string'
      schema.format = 'date-time'
      typeAssigned = true
    } else if (validator === validateIsEmail) {
      schema.type = 'string'
      schema.format = 'email'
      typeAssigned = true
    } else if (validator === validateIsUrl) {
      schema.type = 'string'
      schema.format = 'uri'
      typeAssigned = true
    } else if (validator === validateIsSecret) {
      schema.type = 'string'
      schema.format = 'password'
      typeAssigned = true
    } else if (validator === validateMatches) {
      schema.type = 'string'
      typeAssigned = true
      const { pattern } = validatorOptions as { pattern: RegExp }
      // JSON Schema patterns have no flags: one that changes the meaning stays server-side.
      if (!/[ims]/.test(pattern.flags)) schema.pattern = pattern.source
    } else if (validator === validateArray) {
      schema.type = 'array'
      typeAssigned = true
      const arrOpts = validatorOptions as IValidateArrayOptionsWithItemsValidators | undefined
      if (arrOpts?.minLength != null) schema.minItems = arrOpts.minLength
      if (arrOpts?.maxLength != null) schema.maxItems = arrOpts.maxLength
      if (arrOpts?.itemsValidator && arrOpts.itemsValidator.length > 0) {
        const itemValidatorInfos: IPropertyValidatorInfo[] = arrOpts.itemsValidator.map(
          (iv, idx) => ({
            propertyName: `__item_${idx}`,
            validator: iv.validator,
            validatorOptions: iv.options,
          }),
        )
        schema.items = buildPropertySchema(itemValidatorInfos, undefined, deps)
      } else {
        schema.items = { type: 'string' }
      }
    } else if (validator === validateModel) {
      const modelInfo = validatorOptions as IModelValidatorsInfo<any> | undefined
      schema.type = 'object'
      typeAssigned = true
      if (modelInfo) {
        const built = buildModelSchema(modelInfo, deps)
        schema.properties = built.properties
        if (built.required && built.required.length > 0) {
          schema.required = built.required
        }
        schema.additionalProperties = false
      }
    } else if (validator === validateIsOneOf) {
      schema.type = 'object'
      typeAssigned = true
      schema.anyOf = oneOfSchemas(validatorOptions as IValidateIsOneOfOptions, deps)
    } else if (validator === validateIsRecord) {
      schema.type = 'object'
      typeAssigned = true
      const opts = validatorOptions as { keyType: string; valueType: string } | undefined
      if (opts) {
        schema.additionalProperties = { type: opts.valueType as any }
      }
    } else if (validator === validateIsIn) {
      const opts = validatorOptions as
        { values: readonly (string | number | boolean | null)[] } | undefined
      if (opts) {
        schema.enum = [...opts.values]
        if (!typeAssigned) {
          const sample = opts.values.find((x) => x != null)
          const t = typeof sample
          if (t === 'string' || t === 'number' || t === 'boolean') {
            schema.type = t as any
            typeAssigned = true
          }
        }
      }
    } else if (validator === validateMaxLength) {
      schema.type = 'string'
      typeAssigned = true
      schema.maxLength = (validatorOptions as IValidateMaxLengthOptions).limit
    } else if (validator === validateMin) {
      const limit = numericLimit(validatorOptions)
      if (limit !== undefined) schema.minimum = limit
    } else if (validator === validateMax) {
      const limit = numericLimit(validatorOptions)
      if (limit !== undefined) schema.maximum = limit
    } else if (validator === validateIsNotEmpty) {
      if (schema.type === 'array') {
        if (schema.minItems == null || schema.minItems < 1) schema.minItems = 1
      } else {
        if (schema.minLength == null || schema.minLength < 1) schema.minLength = 1
      }
    }
  }

  // `@min` and `@max` compare numbers: on a text they do not limit its length.
  if (schema.type !== 'number') {
    delete schema.minimum
    delete schema.maximum
  }
  return schema
}

function numericLimit(options: unknown): number | undefined {
  const limit = Number((options as { limit?: unknown } | undefined)?.limit)
  return Number.isNaN(limit) ? undefined : limit
}

/** The shapes whose schema is being built: one met again contains itself. */
const building = new Set<Function>()

/** One object per shape, each with the key fixed to its name: `anyOf` (OpenAI strict takes no `oneOf`). */
function oneOfSchemas(
  { key, variants }: IValidateIsOneOfOptions,
  deps: IBuildSchemaDeps,
): IToolParameterSchema[] {
  const store = container.resolve(ValidationMetadataStore)
  return Object.entries(variants).map(([kind, variant]) => {
    if (building.has(variant)) {
      throw new Error(
        `${variant.name} contains itself through @isOneOf: a shape cannot contain its own class`,
      )
    }
    building.add(variant)
    let built: ReturnType<typeof buildModelSchema>
    try {
      built = buildModelSchema(store.getModelValidatorsInfo(variant), deps)
    } finally {
      building.delete(variant)
    }
    const { [key]: _declared, ...fields } = built.properties
    return {
      type: 'object',
      properties: { [key]: { type: 'string', enum: [kind] }, ...fields },
      required: [key, ...built.required.filter((name) => name !== key)],
      additionalProperties: false,
    }
  })
}

export function buildModelSchema(
  modelInfo: IModelValidatorsInfo<any>,
  deps: IBuildSchemaDeps,
): { properties: Record<string, IToolParameterSchema>; required: string[] } {
  const properties: Record<string, IToolParameterSchema> = {}
  const required: string[] = []

  const descriptions = deps.descriptionStore.getModelDescriptions(modelInfo.modelConstructor)
  const descByName = new Map(descriptions.map((d) => [d.propertyName, d]))

  for (const propertyName in modelInfo.properties) {
    const propInfo = modelInfo.properties[propertyName]
    if (!propInfo) continue
    const desc = descByName.get(propertyName)?.description
    const validators = propInfo.validators ?? []
    const schema = buildPropertySchema(validators, desc, deps)
    warnIfLimitsTexts(modelInfo.modelConstructor, propertyName, validators, schema.items)
    properties[propertyName] = withDefault(schema, propInfo.default)
    if (!propInfo.isOptional) required.push(propertyName)
  }

  return { properties, required }
}

/** The lists already warned about, as `Model.property`. */
const warned = new Set<string>()

/**
 * `@min` and `@max` next to `@isArray` are for each item, as a number. In a list
 * of texts they limit nothing, which is not what who wrote them expects.
 */
function warnIfLimitsTexts(
  model: Function,
  property: string,
  validators: IPropertyValidatorInfo[],
  items: IToolParameterSchema | undefined,
): void {
  if (items?.type !== 'string' || items.format === 'date-time') return
  const list = validators.find(({ validator }) => validator === validateArray)
  const { itemsValidator = [] } = (list?.validatorOptions ??
    {}) as Partial<IValidateArrayOptionsWithItemsValidators>
  const limits = itemsValidator.some(
    ({ validator }) => validator === validateMin || validator === validateMax,
  )
  const name = `${model.name}.${property}`
  if (!limits || warned.has(name)) return
  warned.add(name)
  logger.warn(
    `${name} is a list of texts, and @min and @max compare each one as a number: they limit ` +
      'nothing. Use @isArray({ minLength, maxLength }) for how many there are, @maxLength for ' +
      'the length of each text, or @isNumber() if they are numbers',
  )
}

/**
 * A property's schema with its field initializer as `default`, so the model
 * (and a form) knows what leaving it out means. Blank values (`''`, `[]`,
 * `null`) say nothing worth showing and are left out.
 */
export function withDefault(schema: IToolParameterSchema, value: unknown): IToolParameterSchema {
  const blank =
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  if (!blank) schema.default = value instanceof Date ? value.toISOString() : value
  return schema
}
