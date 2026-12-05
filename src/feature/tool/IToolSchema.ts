import { type IToolHints, type IToolIcon } from './IToolOptions'

export interface IToolParameterSchema {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  description?: string
  enum?: (string | number | boolean | null)[]
  format?: string
  /** A regular expression the string must match (`@matches`). */
  pattern?: string
  /** The field initializer's value: what the field takes when left out. */
  default?: unknown
  /** One of these shapes (`@isOneOf`): an object per kind, told apart by a discriminator. */
  anyOf?: IToolParameterSchema[]
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
  items?: IToolParameterSchema
  properties?: Record<string, IToolParameterSchema>
  required?: string[]
  additionalProperties?: boolean | IToolParameterSchema
}

export interface IToolParameter {
  name: string
  required: boolean
  schema: IToolParameterSchema
}

/**
 * Provider-neutral tool description shipped to the LLM. Shared by mindsets
 * (end-user chatbots) and agents (dev-facing). `IMindsetTool` is a
 * backwards-compatible alias of this type.
 */
export interface IToolSchema {
  language: string
  name: string
  description: string
  parameters: IToolParameter[]
  /** Display title, from `@toolOptions`. */
  title?: string
  /** Behavior hints, from `@toolOptions`. */
  hints?: IToolHints
  /** JSON Schema of the returned value, from `@toolOptions({ returns })`. */
  outputSchema?: IToolParameterSchema
  icons?: IToolIcon[]
}
