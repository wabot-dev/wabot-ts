import { DescriptionMetadataStore } from '@/core/description'
import { type IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import { validateModel, ValidationMetadataStore } from '@/core/validation'
import { buildModelSchema, ToolInterrupt } from '@/feature/tool'
import { McpError } from './McpError'
import { digest } from './McpRequestState'
import {
  type IMcpClientCapabilities,
  type IMcpElicitProperty,
  type IMcpElicitResult,
  type IMcpElicitSchema,
  type IMcpInputRequest,
  type McpElicitAction,
} from './protocol'

export type McpElicitationMode = 'form' | 'url'

/**
 * Stops the request because it needs input from the client first — not an
 * error. The runtime answers `input_required` with the questions asked.
 */
export class McpInputRequired extends ToolInterrupt {
  constructor() {
    super('The MCP request needs input from the client')
    this.name = 'McpInputRequired'
  }
}

/**
 * Stops the request because it needs a capability the client did not
 * declare. The runtime answers `-32021` (the spec's
 * `MissingRequiredClientCapabilityError`) instead of a tool error.
 */
export class McpCapabilityRequired extends ToolInterrupt {
  constructor(readonly requiredCapabilities: IMcpClientCapabilities) {
    super(
      `This client did not declare the capabilities the request needs: ${JSON.stringify(requiredCapabilities)}`,
    )
    this.name = 'McpCapabilityRequired'
  }

  toMcpError(): McpError {
    return McpError.missingClientCapability(this.requiredCapabilities, this.message)
  }
}

/** Elicitation modes the client declared; `elicitation: {}` means form only. */
export function clientElicitationModes(
  capabilities: IMcpClientCapabilities | undefined,
): Set<McpElicitationMode> {
  const elicitation = capabilities?.elicitation
  const modes = new Set<McpElicitationMode>()
  if (!elicitation || typeof elicitation !== 'object') return modes
  if ('form' in elicitation) modes.add('form')
  if ('url' in elicitation) modes.add('url')
  if (modes.size === 0) modes.add('form')
  return modes
}

const ACTIONS: readonly McpElicitAction[] = ['accept', 'decline', 'cancel']

function isElicitResult(value: unknown): value is IMcpElicitResult {
  if (!value || typeof value !== 'object') return false
  const { action, content } = value as IMcpElicitResult
  if (!ACTIONS.includes(action)) return false
  if (content === undefined) return true
  if (!content || typeof content !== 'object' || Array.isArray(content)) return false
  return Object.values(content).every(
    (v) =>
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      (Array.isArray(v) && v.every((item) => typeof item === 'string')),
  )
}

/** An answer, bound to the digest of the question it answers. */
export interface IMcpInputAnswer {
  question: string
  result: IMcpElicitResult
}

/**
 * The inputs of one request: the answers it already has (carried in the
 * signed request state) and the questions this execution asked.
 *
 * The request runs again from the start on every round, so each input is
 * found by its key — explicit, or its position (`input-1`, `input-2`, …) —
 * and an answer only counts for the very question it was given to: if the
 * question at that key changed between rounds, it is asked again.
 */
export class McpInputRound {
  readonly answers: Record<string, IMcpInputAnswer> = {}
  readonly pending: Record<string, IMcpInputRequest> = {}
  private calls = 0

  get hasPending(): boolean {
    return Object.keys(this.pending).length > 0
  }

  /** Questions asked this round, by key: what the next request state remembers. */
  get asked(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.pending).map(([key, request]) => [key, digest(request)]),
    )
  }

  /**
   * Restore a retried request: earlier answers, then the client's responses
   * to the questions asked last round. Anything else in `responses` is
   * ignored, as the spec says. Returns false when a response is malformed.
   */
  resume(
    answers: Record<string, IMcpInputAnswer>,
    asked: Record<string, string>,
    responses: unknown,
  ): boolean {
    Object.assign(this.answers, answers)
    if (responses === undefined) return true
    if (!responses || typeof responses !== 'object' || Array.isArray(responses)) return false
    for (const [key, question] of Object.entries(asked)) {
      const response = (responses as Record<string, unknown>)[key]
      if (response === undefined) continue
      if (!isElicitResult(response)) return false
      this.answers[key] = { question, result: response }
    }
    return true
  }

  /**
   * The answer to `request` at `key` (or the next position), or no result
   * after recording it as a question to ask. Synchronous, so inputs asked
   * together (`Promise.all`) go out in the same round.
   */
  answer(request: IMcpInputRequest, key?: string): { key: string; result?: IMcpElicitResult } {
    const position = ++this.calls
    const at = key ?? `input-${position}`
    if (at in this.pending) {
      throw new Error(`Two inputs of the same MCP request use the key '${at}'`)
    }
    const known = this.answers[at]
    if (known && known.question === digest(request)) return { key: at, result: known.result }
    this.pending[at] = request
    return { key: at }
  }

  /** Forget an answer that turned out unusable, so its question is asked again. */
  reject(key: string, request: IMcpInputRequest): void {
    delete this.answers[key]
    this.pending[key] = request
  }
}

const schemas = new WeakMap<Function, IMcpElicitSchema>()

/**
 * The form of an elicitation, from a model class: its validators become a
 * flat JSON Schema (strings, numbers, booleans, enums, multi-select enums),
 * `@description` the field help and field initializers the defaults.
 */
export function elicitationSchema(model: IConstructor<any>): IMcpElicitSchema {
  const cached = schemas.get(model)
  if (cached) return cached
  const info = container.resolve(ValidationMetadataStore).getModelValidatorsInfo(model)
  const { properties, required } = buildModelSchema(info, {
    descriptionStore: container.resolve(DescriptionMetadataStore),
  })
  let defaults: Record<string, unknown> = {}
  try {
    defaults = new (model as any)()
  } catch {
    // a model whose constructor needs arguments has no defaults
  }
  const form: Record<string, IMcpElicitProperty> = {}
  for (const [name, schema] of Object.entries(properties)) {
    const flat =
      schema.type === 'string' ||
      schema.type === 'number' ||
      schema.type === 'integer' ||
      schema.type === 'boolean' ||
      (schema.type === 'array' && schema.items?.type === 'string' && schema.items.enum)
    if (!flat) {
      throw new Error(
        `${model.name}.${name}: elicitation forms only take strings, numbers, booleans and enums (got ${schema.type})`,
      )
    }
    const value = defaults[name]
    const blank =
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && !value.length)
    form[name] = {
      ...(schema as IMcpElicitProperty),
      ...(blank ? {} : { default: value instanceof Date ? value.toISOString() : value }),
    }
  }
  const built: IMcpElicitSchema = {
    type: 'object',
    properties: form,
    ...(required.length > 0 ? { required } : {}),
  }
  schemas.set(model, built)
  return built
}

/** The submitted form as a validated instance of the model, or undefined if it does not fit. */
export function parseElicitedContent<T>(
  model: IConstructor<T>,
  content: IMcpElicitResult['content'],
): T | undefined {
  const info = container.resolve(ValidationMetadataStore).getModelValidatorsInfo(model)
  const { value, error } = validateModel(content ?? {}, info)
  return error ? undefined : value
}
