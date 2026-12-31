import { Container } from '@/core/injection'
import { IConstructor } from '@/core/generics'
import { CustomError } from '@/core/error'
import { clientError } from '@/core/error/clientError'
import { Logger } from '@/core/logger'
import { addCount, withSpan } from '@/core/observability'
import { DescriptionMetadataStore } from '@/core/description'
import { flattenValidationError, validateModel } from '@/core/validation'
import { IToolSchema } from './IToolSchema'
import { IToolClassInfo, IToolFunctionInfo, ToolMetadataStore } from './ToolMetadataStore'
import { buildModelSchema, buildPropertySchema, withDefault } from './buildParameterSchema'
import { IToolParameterSchema } from './IToolSchema'
import { ToolInterrupt } from './ToolInterrupt'
import { toolNotAllowed } from './toolNotAllowed'
import { ToolSimulations } from './ToolSimulations'
import { ToolNote } from './withNote'

/**
 * Outcome of {@link ToolInvoker.invoke}: what the tool returned, or why the
 * call failed.
 */
export interface IToolInvocation {
  /** True when the arguments were invalid or the tool threw. */
  isError: boolean
  /** The model-visible text: the stringified return value or the error description. */
  text: string
  /** The value the tool returned (successful calls only). */
  value?: unknown
  /**
   * The returned value as plain JSON, checked against the model declared
   * with `@toolOptions({ returns })`. Only for tools that declare one.
   */
  structured?: unknown
  /** Why the call failed, as an object (failed calls only): `text` is its JSON. */
  error?: IToolCallError
  /** The note the tool returned with {@link withNote}; `text` ends with it. */
  note?: string
}

/** The text of the result alone, without the note that follows it. */
export function resultTextOf(invocation: IToolInvocation): string {
  const { text, note } = invocation
  return note === undefined
    ? text
    : text.slice(0, text.length - note.length - NOTE_SEPARATOR.length)
}

const NOTE_SEPARATOR = '\n\n'

/** A failed tool call, as the model reads it: never the internals of an error. */
export interface IToolCallError {
  /** `Internal error` for anything but a 4xx `CustomError`, whose message it is. */
  message: string
  /** `INVALID_ARGUMENTS`, `TOOL_NOT_ALLOWED`, or the `code` of the `CustomError` thrown. */
  code?: string
  /** The `humanMessage` of the `CustomError` thrown: always shown. */
  humanMessage?: string
  /** One issue per field, when the arguments or the returned value did not validate. */
  issues?: { path: string; message: string }[]
}

/** A tool selector: either the tool class itself or one of its function names. */
export type IToolRef = IConstructor<any> | string

export interface IToolInvokerOptions {
  /** If set, only these tools (class or function name) are exposed/callable: none if empty. */
  allow?: IToolRef[]
  /** These tools (class or function name) are never exposed/callable. */
  deny?: IToolRef[]
  /**
   * When true, honor `exposeToMindsets: false` on a tool class: such tools are
   * hidden unless explicitly allow-listed. Used on the mindset→agent delegation
   * path so a mindset can never reach privileged agent tools.
   */
  forMindset?: boolean
}

/**
 * Provider-neutral tool runtime shared by mindsets and agents. Turns a set of
 * `@tools` classes into the LLM tool schema ({@link schema}) and dispatches
 * model function calls back into the DI-resolved instances ({@link call}),
 * with validation and gating.
 */
export class ToolInvoker {
  private logger = new Logger('wabot:tool-invoker')

  private readonly toolClasses: IConstructor<any>[]

  constructor(
    toolClasses: IConstructor<any>[],
    private container: Container,
    private metadataStore: ToolMetadataStore,
    private descriptionStore: DescriptionMetadataStore,
    private options: IToolInvokerOptions = {},
  ) {
    // De-duplicate the class list so a class listed twice doesn't look like a
    // name collision below.
    this.toolClasses = [...new Set(toolClasses)]
  }

  schema(): IToolSchema[] {
    const built = this.toolClasses
      .map((ctor) => this.metadataStore.getToolClassInfo(ctor))
      .flatMap((info) =>
        info.functions
          .filter((fn) => this.isAllowed(info, fn))
          .map((fn) => ({
            owner: (fn.moduleConstructor as { name?: string })?.name ?? 'unknown',
            schema: this.buildFunctionSchema(info, fn),
          })),
      )
    this.assertUniqueNames(built)
    return built.map((b) => b.schema)
  }

  private buildFunctionSchema(info: IToolClassInfo, fn: IToolFunctionInfo): IToolSchema {
    const deps = { descriptionStore: this.descriptionStore }
    const propertyValidators = fn.argsValidatorsInfo?.properties ?? {}
    return {
      language: info.config?.language ?? 'english',
      name: fn.name,
      description: fn.description,
      parameters: fn.argsDescriptions.map((arg) => {
        const propInfo = propertyValidators[arg.propertyName]
        return {
          name: arg.propertyName,
          required: !propInfo?.isOptional,
          schema: withDefault(
            buildPropertySchema(
              propInfo?.validators ?? [],
              this.paramDescription(arg.description, arg.typeDescriptor),
              deps,
            ),
            propInfo?.default,
          ),
        }
      }),
      ...this.optionsSchema(fn),
    }
  }

  /** Title, hints, icons and output schema declared with `@toolOptions`. */
  private optionsSchema(fn: IToolFunctionInfo): Partial<IToolSchema> {
    const options = fn.options
    if (!options) return {}
    const { title, readOnly, destructive, idempotent, openWorld, icons } = options
    const hints = Object.fromEntries(
      Object.entries({ readOnly, destructive, idempotent, openWorld }).filter(
        ([, value]) => value !== undefined,
      ),
    )
    const shown = typeof title === 'function' ? title(this.container) : title
    return {
      ...(shown ? { title: shown } : {}),
      ...(Object.keys(hints).length > 0 ? { hints } : {}),
      ...(icons ? { icons } : {}),
      ...(fn.returns ? { outputSchema: this.outputSchema(fn.returns) } : {}),
    }
  }

  private outputSchema(returns: NonNullable<IToolFunctionInfo['returns']>): IToolParameterSchema {
    const { properties, required } = buildModelSchema(returns.validatorsInfo, {
      descriptionStore: this.descriptionStore,
    })
    const object: IToolParameterSchema = {
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    }
    return returns.isArray ? { type: 'array', items: object } : object
  }

  /**
   * Two exposed tool functions with the same name are ambiguous — the model
   * can't disambiguate them and {@link call} would silently dispatch to the
   * first. Fail fast with a clear message instead.
   */
  private assertUniqueNames(built: { owner: string; schema: IToolSchema }[]): void {
    const ownersByName = new Map<string, string[]>()
    for (const b of built) {
      const owners = ownersByName.get(b.schema.name) ?? []
      owners.push(b.owner)
      ownersByName.set(b.schema.name, owners)
    }
    const conflicts = [...ownersByName.entries()].filter(([, owners]) => owners.length > 1)
    if (conflicts.length > 0) {
      const details = conflicts
        .map(([name, owners]) => `'${name}' (${owners.join(', ')})`)
        .join('; ')
      throw new CustomError({
        httpCode: 500,
        code: 'DUPLICATE_TOOL_NAME',
        message:
          `Duplicate tool name(s) exposed to the model: ${details}. Tool function ` +
          `names must be unique across the set; rename a method or exclude one with allow/deny.`,
      })
    }
  }

  async call(name: string, params: string): Promise<string> {
    return (await this.callWithOutcome(name, params)).text
  }

  /**
   * {@link call}, reporting the outcome: whether it failed and why, besides
   * the text the model reads. A tool not available here and arguments that
   * are not JSON are failed calls too, never thrown.
   */
  async callWithOutcome(name: string, params: string): Promise<IToolInvocation> {
    return withSpan('tool.call', { 'wabot.tool': name }, async () => {
      addCount('wabot.tool.calls', 1, { tool: name })
      return this.invokeTool(name, params)
    })
  }

  /**
   * Whether `name` is a tool exposed in this context (registered and not
   * filtered out by allow/deny/forMindset) — i.e. one {@link schema} lists.
   */
  has(name: string): boolean {
    const entry = this.findEntry(name)
    return !!entry && this.isAllowed(entry.info, entry.fn)
  }

  /**
   * Run a tool with already-parsed arguments and report the outcome
   * structurally, for callers that must tell a failed call from a successful
   * one (an MCP `tools/call` sets `isError`). Invalid arguments and exceptions
   * thrown by the tool are failures, never thrown: `text` carries the same
   * description {@link call} would hand the model. A name that is not
   * exposed in this context throws — check {@link has} first — and so does
   * a {@link ToolInterrupt}, which is not a failure.
   */
  async invoke(name: string, args: unknown): Promise<IToolInvocation> {
    return withSpan('tool.call', { 'wabot.tool': name }, async () => {
      addCount('wabot.tool.calls', 1, { tool: name })
      const entry = this.findEntry(name)
      if (!entry || !this.isAllowed(entry.info, entry.fn)) {
        throw new CustomError({
          httpCode: 400,
          code: 'FUNCTION_NOT_WHITELISTED',
          message: `Function '${name}' is not available in this context`,
        })
      }
      return this.execute(entry.fn, args ?? {}, JSON.stringify(args ?? {}))
    })
  }

  private findEntry(name: string): { info: IToolClassInfo; fn: IToolFunctionInfo } | undefined {
    return this.toolClasses
      .map((ctor) => this.metadataStore.getToolClassInfo(ctor))
      .flatMap((info) => info.functions.map((fn) => ({ info, fn })))
      .find((x) => x.fn.name === name)
  }

  private async invokeTool(name: string, params: string): Promise<IToolInvocation> {
    const entry = this.findEntry(name)

    if (!entry) {
      throw new CustomError({
        httpCode: 400,
        code: 'FUNCTION_NOT_WHITELISTED',
        message: `Function '${name}' is not registered in mindset tools`,
      })
    }

    if (!this.isAllowed(entry.info, entry.fn)) {
      this.logger.warn(`Function '${name}' is not allowed in this context`)
      return toolNotAllowed(name)
    }

    let paramsObj: any
    try {
      paramsObj = JSON.parse(params)
    } catch (parseError) {
      const message =
        'The function call arguments are not valid JSON. Re-issue the call with a valid JSON object.'
      const aiResponse = JSON.stringify({
        error: 'INVALID_JSON_ARGUMENTS',
        message,
        details: parseError instanceof Error ? parseError.message : String(parseError),
      })
      this.logger.error(`Function '${name}' received non-JSON arguments`, { params, parseError })
      return { isError: true, text: aiResponse, error: { code: 'INVALID_JSON_ARGUMENTS', message } }
    }

    return this.execute(entry.fn, paramsObj, params)
  }

  /** Validate the arguments and run the tool. `rawParams` is only for logs. */
  private async execute(
    fnMetadata: IToolFunctionInfo,
    args: unknown,
    rawParams: string,
  ): Promise<IToolInvocation> {
    const name = fnMetadata.name
    let paramsObj: any = args

    const modelValidationInfo = fnMetadata.argsValidatorsInfo
    if (modelValidationInfo) {
      const validation = validateModel(paramsObj, modelValidationInfo)
      if (validation.error) {
        const message =
          'The provided arguments did not pass validation. Inspect the errors below and re-issue the call with corrected arguments.'
        const issues = flattenValidationError(validation.error)
        const aiResponse = JSON.stringify({ error: 'INVALID_ARGUMENTS', message, details: issues })
        this.logger.warn(`Function '${name}' received invalid arguments`, {
          params: rawParams,
          errors: validation.error,
        })
        return {
          isError: true,
          text: aiResponse,
          error: { code: 'INVALID_ARGUMENTS', message, issues },
        }
      }
      paramsObj = validation.value
    }

    try {
      const returned = await this.run(fnMetadata, paramsObj)
      if (!(returned instanceof ToolNote)) return await this.result(fnMetadata, returned)
      // `withNote(this.toDto(x), …)` with an async toDto: the value is awaited too.
      const result = await this.result(fnMetadata, await returned.value)
      if (result.isError) return result
      const note = String(returned.note)
      return { ...result, text: `${result.text}${NOTE_SEPARATOR}${note}`, note }
    } catch (error) {
      // Not a failure: the tool hands control back to whoever runs it.
      if (error instanceof ToolInterrupt) throw error
      const aiResponse = await this.functionErrorToString(error)
      if (error instanceof Error) {
        this.logger.error(`Function '${name}' threw an exception`, error, { aiResponse })
      } else {
        this.logger.error(`Function '${name}' threw a non-Error value`, { error, aiResponse })
      }
      return { isError: true, text: aiResponse, error: callError(error, aiResponse) }
    }
  }

  private run({ moduleConstructor, name }: IToolFunctionInfo, params: unknown): unknown {
    if (this.container.isRegistered(ToolSimulations, true)) {
      const simulations = this.container.resolve(ToolSimulations)
      return simulations.run(this.container, moduleConstructor, name, params)
    }
    return this.container.resolve<any>(moduleConstructor)[name](params)
  }

  private async result(fnMetadata: IToolFunctionInfo, response: unknown): Promise<IToolInvocation> {
    if (fnMetadata.returns) {
      return await this.structuredResult(fnMetadata, response)
    }
    if (!response) {
      return { isError: false, text: 'success', value: response }
    }
    return {
      isError: false,
      text: await this.functionResponseToString(response),
      value: response,
    }
  }

  /**
   * Result of a tool that declared `returns`: the value as plain JSON, checked
   * against the model. A mismatch is a bug in the tool, reported as a failed
   * call rather than handing clients data that breaks the advertised schema.
   */
  private async structuredResult(
    fnMetadata: IToolFunctionInfo,
    response: unknown,
  ): Promise<IToolInvocation> {
    const returns = fnMetadata.returns!
    const json = response === undefined ? null : JSON.parse(JSON.stringify(response))
    const items: unknown[] | null = returns.isArray ? (Array.isArray(json) ? json : null) : [json]
    const errors: { path: string; message: string }[] = []
    const values: unknown[] = []
    if (!items) {
      errors.push({ path: '(root)', message: 'expected an array' })
    } else {
      items.forEach((item, index) => {
        const { value, error } = validateModel(item, returns.validatorsInfo)
        if (error)
          errors.push(...flattenValidationError(error, returns.isArray ? `[${index}]` : ''))
        else values.push(value)
      })
    }
    if (errors.length > 0) {
      this.logger.error(
        `Function '${fnMetadata.name}' returned a value that does not match its declared ${returns.model.name}`,
        { errors },
      )
      const message = `The tool returned data that does not match its declared output (${returns.model.name}).`
      return {
        isError: true,
        text: JSON.stringify({ error: 'INVALID_TOOL_OUTPUT', message, details: errors }),
        error: { code: 'INVALID_TOOL_OUTPUT', message, issues: errors },
      }
    }
    // Send what was validated — only the declared fields — so the result
    // honours the outputSchema it advertises (no additional properties).
    const structured = JSON.parse(JSON.stringify(returns.isArray ? values : values[0]))
    return { isError: false, text: JSON.stringify(structured), value: response, structured }
  }

  private isAllowed(info: IToolClassInfo, fn: IToolFunctionInfo): boolean {
    const ctor = fn.moduleConstructor
    const name = fn.name
    const { allow, deny, forMindset } = this.options

    const matches = (ref: IToolRef) => ref === ctor || ref === name

    if (deny && deny.some(matches)) return false

    const explicitlyAllowed = allow ? allow.some(matches) : false

    if (forMindset && info.config?.exposeToMindsets === false && !explicitlyAllowed) {
      return false
    }

    return allow ? explicitlyAllowed : true
  }

  protected paramDescription(rawDescription: string, rawType: string) {
    let description = rawDescription.replaceAll('#', ' ').trim()
    if (rawType === 'date') {
      description = `${description}\nFormat: ISO 8601 - YYYY-MM-DDTHH:mm:ssZ`
    }
    return description
  }

  async functionResponseToString(response: any): Promise<string> {
    if (response instanceof Response) {
      const contentType = response.headers.get('Content-Type') || ''
      let body: any

      try {
        body = contentType.includes('application/json')
          ? await response.json()
          : await response.text()
      } catch (error) {
        body = { message: response.ok ? 'OK' : 'Unable to parse error body' }
      }

      return JSON.stringify({
        httpCode: response.status,
        body: typeof body === 'object' ? body : { message: body },
      })
    }

    // Values that know how to describe themselves to a model (e.g. McpContent).
    if (typeof response?.toToolText === 'function') {
      return String(response.toToolText())
    }

    const type = typeof response
    if (type === 'string') {
      return response
    } else if (type === 'boolean' || type === 'number') {
      return `${response}`
    } else {
      return JSON.stringify(response)
    }
  }

  async functionErrorToString(error: any): Promise<string> {
    if (error instanceof Response) {
      return await this.functionResponseToString(error)
    }

    if (error?.response && typeof error.response === 'object' && error.response.status) {
      const { status, data } = error.response

      return JSON.stringify({
        httpCode: status,
        body: typeof data === 'object' ? data : { message: data?.toString?.() || 'Unknown error' },
      })
    }

    // The model reads the same in development and production: what it gets is
    // part of how the app behaves. The whole error is in the log (see clientError).
    return JSON.stringify(clientError(error, true).error)
  }
}

/** The error of a thrown value, as the model reads it (see {@link clientError}). */
function callError(error: unknown, text: string): IToolCallError {
  if (error instanceof Response || (error as any)?.response?.status) {
    return { message: text } // an HTTP answer passed through: its text is what the model reads
  }
  const { message, code, humanMessage } = clientError(error, true).error
  return {
    message,
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof humanMessage === 'string' && humanMessage ? { humanMessage } : {}),
  }
}
