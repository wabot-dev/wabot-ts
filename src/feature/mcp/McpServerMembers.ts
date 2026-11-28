import { DescriptionMetadataStore } from '@/core/description'
import { type IConstructor } from '@/core/generics'
import { type DependencyContainer } from '@/core/injection'
import {
  flattenValidationError,
  type IModelValidatorsInfo,
  validateModel,
  ValidationMetadataStore,
} from '@/core/validation'
import { validateIsBoolean } from '@/core/validation/validators/is-boolean/validateIsBoolean'
import { validateIsIn } from '@/core/validation/validators/is-in/validateIsIn'
import { McpContent, McpResourceContents } from './McpContent'
import { McpError } from './McpError'
import {
  type IMcpMemberMetadata,
  type IMcpResourceListEntry,
  McpServerMetadataStore,
} from './metadata'
import {
  type IMcpCompletion,
  type IMcpCompletionRef,
  type IMcpContentBlock,
  type IMcpPrompt,
  type IMcpPromptMessage,
  type IMcpResource,
  type IMcpResourceContents,
  type IMcpResourceTemplate,
  MCP_ERROR,
} from './protocol'
import { UriTemplate } from './UriTemplate'

type Member<K extends IMcpMemberMetadata['kind']> = Extract<IMcpMemberMetadata, { kind: K }>

/** Where an argument's suggestions come from: its own method, or its declared values. */
type ICompletionSource = { member: Member<'completion'> } | { values: string[] }

interface IResourceEntry {
  member: Member<'resource'>
  definition: IMcpResource
}

interface ITemplateEntry {
  member: Member<'template'>
  definition: IMcpResourceTemplate
  template: UriTemplate
  params?: IModelValidatorsInfo<any>
  completions: Map<string, ICompletionSource>
}

interface IListEntry {
  member: Member<'list'>
  template: ITemplateEntry
}

interface IPromptEntry {
  member: Member<'prompt'>
  definition: IMcpPrompt
  args?: IModelValidatorsInfo<any>
  completions: Map<string, ICompletionSource>
}

/** Parameter types reflected for plain values: the method gets the raw record. */
const PLAIN_TYPES = new Set<Function>([Object, String, Number, Boolean, Array])

export interface IMcpReadResult {
  contents: IMcpResourceContents[]
  ttlMs: number
}

export interface IMcpListResourcesPage {
  resources: IMcpResource[]
  nextCursor?: string
  ttlMs: number
}

export interface IMcpPromptResult {
  description?: string
  messages: IMcpPromptMessage[]
}

/** `resources/list` cursor: the list to continue with, and that list's own cursor. */
function encodeListCursor(list: string, cursor?: string): string {
  return Buffer.from(
    JSON.stringify(cursor === undefined ? { l: list } : { l: list, c: cursor }),
  ).toString('base64url')
}

const DEFAULT_PAGE_SIZE = 100
/** `completion/complete` sends at most this many values. */
const MAX_COMPLETION_VALUES = 100

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}

function isAbsoluteUri(uri: string): boolean {
  try {
    new URL(uri)
    return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(uri)
  } catch {
    return false
  }
}

/** Template variables and prompt arguments arrive as strings: convert to the declared type. */
function coerceString(value: string, typeDescriptor: string | undefined): unknown {
  switch (typeDescriptor) {
    case 'number':
      return value.trim() !== '' && !Number.isNaN(Number(value)) ? Number(value) : value
    case 'boolean':
      return value === 'true' ? true : value === 'false' ? false : value
    case 'date':
      return Number.isNaN(Date.parse(value)) ? value : new Date(value)
    default:
      return value
  }
}

/** Suggestions that need no code: the values of `@isIn`, or true/false for `@isBoolean`. */
function declaredValues(
  info: IModelValidatorsInfo<any> | undefined,
  properties: readonly string[],
): Map<string, ICompletionSource> {
  const completions = new Map<string, ICompletionSource>()
  for (const property of properties) {
    for (const { validator, validatorOptions } of info?.properties[property]?.validators ?? []) {
      if (validator === validateIsIn) {
        const values = (validatorOptions as { values: readonly unknown[] }).values
        completions.set(property, {
          values: values.filter((v) => v !== null && v !== undefined).map(String),
        })
      } else if (validator === validateIsBoolean) {
        completions.set(property, { values: ['true', 'false'] })
      }
    }
  }
  return completions
}

/** Values matching what the user typed: those starting with it first, then those containing it. */
function matching(values: string[], typed: string): string[] {
  const needle = typed.toLowerCase()
  const starts = values.filter((v) => v.toLowerCase().startsWith(needle))
  const contains = values.filter(
    (v) => !v.toLowerCase().startsWith(needle) && v.toLowerCase().includes(needle),
  )
  return [...starts, ...contains]
}

function typeOf(info: IModelValidatorsInfo<any>, property: string): string | undefined {
  return (info.properties[property]?.validators ?? []).find((v: any) => v?.typeDescriptor)
    ?.typeDescriptor
}

/**
 * The `@mcpResource`, `@mcpResourceTemplate`, `@mcpResourceList`,
 * `@mcpPrompt` and `@mcpCompletion` methods of one `@mcpServer` class: their definitions, built and checked once at startup,
 * and the calls that run them on a per-request instance of the server class.
 */
export class McpServerMembers {
  readonly resources: IMcpResource[]
  readonly resourceTemplates: IMcpResourceTemplate[]
  readonly prompts: IMcpPrompt[]

  private readonly resourceEntries = new Map<string, IResourceEntry>()
  private readonly templateEntries: ITemplateEntry[] = []
  private readonly promptEntries = new Map<string, IPromptEntry>()
  private readonly listEntries: IListEntry[] = []

  constructor(
    private readonly serverConstructor: IConstructor<any>,
    baseContainer: DependencyContainer,
  ) {
    const members = baseContainer.resolve(McpServerMetadataStore).getMembers(serverConstructor)
    const validation = baseContainer.resolve(ValidationMetadataStore)
    const descriptions = baseContainer.resolve(DescriptionMetadataStore)

    for (const member of members) {
      if (member.kind === 'resource') this.addResource(member)
      else if (member.kind === 'template') this.addTemplate(member, validation)
      else if (member.kind === 'prompt') this.addPrompt(member, validation, descriptions)
    }
    // Lists and completions name their template or prompt, which may be declared after them.
    for (const member of members) {
      if (member.kind === 'list') this.addList(member)
      else if (member.kind === 'completion') this.addCompletion(member)
    }
    this.resources = [...this.resourceEntries.values()].map((e) => e.definition)
    this.resourceTemplates = this.templateEntries.map((e) => e.definition)
    this.prompts = [...this.promptEntries.values()].map((e) => e.definition)
  }

  get hasResources(): boolean {
    return this.resources.length > 0 || this.resourceTemplates.length > 0
  }

  /** Whether any prompt argument or template variable has suggestions (`completions` capability). */
  get hasCompletions(): boolean {
    return [...this.templateEntries, ...this.promptEntries.values()].some(
      (entry) => entry.completions.size > 0,
    )
  }

  /** Whether any `@mcpResourceList` exists: `resources/list` is then paginated. */
  get hasLists(): boolean {
    return this.listEntries.length > 0
  }

  private where(member: IMcpMemberMetadata): string {
    return `${this.serverConstructor.name}.${member.functionName}`
  }

  private addResource(member: Member<'resource'>) {
    const { uri, name, title, description, mimeType, size, annotations, icons } = member.options
    if (!isAbsoluteUri(uri)) {
      throw new Error(`${this.where(member)}: '${uri}' is not an absolute URI`)
    }
    if (member.paramType) {
      throw new Error(
        `${this.where(member)}: @mcpResource methods take no arguments (use @mcpResourceTemplate for parameters)`,
      )
    }
    if (this.resourceEntries.has(uri)) {
      throw new Error(`${this.where(member)}: resource '${uri}' is already declared`)
    }
    this.resourceEntries.set(uri, {
      member,
      definition: withoutUndefined({
        uri,
        name: name ?? member.functionName,
        title,
        description,
        mimeType,
        size,
        annotations,
        icons,
      }),
    })
  }

  private addTemplate(member: Member<'template'>, validation: ValidationMetadataStore) {
    const { uriTemplate, name, title, description, mimeType, annotations, icons } = member.options
    const template = new UriTemplate(uriTemplate)
    if (!isAbsoluteUri(uriTemplate.replace(/\{[^}]*\}/g, 'x'))) {
      throw new Error(`${this.where(member)}: '${uriTemplate}' is not an absolute URI template`)
    }
    const params = this.modelInfo(member, validation)
    if (params) {
      for (const [property, info] of Object.entries(params.properties)) {
        if (!info?.isOptional && !template.variables.includes(property)) {
          throw new Error(
            `${this.where(member)}: required parameter '${property}' is not a variable of '${uriTemplate}'`,
          )
        }
      }
    }
    this.templateEntries.push({
      member,
      template,
      params,
      completions: declaredValues(params, template.variables),
      definition: withoutUndefined({
        uriTemplate,
        name: name ?? member.functionName,
        title,
        description,
        mimeType,
        annotations,
        icons,
      }),
    })
  }

  private addList(member: Member<'list'>) {
    const { template: name, pageSize } = member.options
    const template = this.templateEntries.find((entry) => entry.member.functionName === name)
    if (!template) {
      throw new Error(
        `${this.where(member)}: @mcpResourceList('${name}') names no @mcpResourceTemplate method of ${this.serverConstructor.name}`,
      )
    }
    if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1)) {
      throw new Error(`${this.where(member)}: pageSize must be a positive integer`)
    }
    this.listEntries.push({ member, template })
  }

  private addPrompt(
    member: Member<'prompt'>,
    validation: ValidationMetadataStore,
    descriptions: DescriptionMetadataStore,
  ) {
    const name = member.options.name ?? member.functionName
    if (this.promptEntries.has(name)) {
      throw new Error(`${this.where(member)}: prompt '${name}' is already declared`)
    }
    const args = this.modelInfo(member, validation)
    const argDescriptions = args
      ? new Map(
          descriptions
            .getModelDescriptions(args.modelConstructor)
            .map((d) => [d.propertyName, d.description]),
        )
      : undefined
    const promptArguments = args
      ? Object.entries(args.properties).map(([property, info]) =>
          withoutUndefined({
            name: property,
            description: argDescriptions?.get(property),
            required: !info?.isOptional,
          }),
        )
      : []
    this.promptEntries.set(name, {
      member,
      args,
      completions: declaredValues(
        args,
        promptArguments.map((a) => a.name),
      ),
      definition: withoutUndefined({
        name,
        title: member.options.title,
        description: member.options.description,
        icons: member.options.icons,
        arguments: promptArguments.length > 0 ? promptArguments : undefined,
      }),
    })
  }

  private addCompletion(member: Member<'completion'>) {
    for (const { target, argument } of member.options.refs) {
      const entry =
        [...this.promptEntries.values()].find((e) => e.member.functionName === target) ??
        this.templateEntries.find((e) => e.member.functionName === target)
      if (!entry) {
        throw new Error(
          `${this.where(member)}: @mcpCompletion('${target}', …) names no @mcpPrompt or @mcpResourceTemplate method of ${this.serverConstructor.name}`,
        )
      }
      if (!this.argumentsOf(entry).includes(argument)) {
        throw new Error(
          `${this.where(member)}: '${argument}' is not an argument of ${this.serverConstructor.name}.${target}`,
        )
      }
      const previous = entry.completions.get(argument)
      if (previous && 'member' in previous) {
        throw new Error(
          `${this.where(member)}: ${target}.${argument} is already completed by ${this.where(previous.member)}`,
        )
      }
      entry.completions.set(argument, { member })
    }
  }

  /** Names a client can complete: the prompt's arguments, or the template's variables. */
  private argumentsOf(entry: IPromptEntry | ITemplateEntry): string[] {
    return 'template' in entry
      ? entry.template.variables
      : (entry.definition.arguments ?? []).map((a) => a.name)
  }

  /**
   * Suggestions for `argument` of a prompt (by name) or a resource template
   * (by its exact URI template), given what the user typed so far.
   */
  async complete(
    ref: IMcpCompletionRef,
    argument: string,
    value: string,
    args: Record<string, string>,
    container: DependencyContainer,
  ): Promise<IMcpCompletion> {
    const entry =
      ref.type === 'ref/prompt'
        ? this.promptEntries.get(ref.name)
        : this.templateEntries.find((e) => e.definition.uriTemplate === ref.uri)
    if (!entry) {
      throw McpError.invalidParams(
        ref.type === 'ref/prompt'
          ? `Unknown prompt: ${ref.name}`
          : `Invalid params: no resource template '${ref.uri}'`,
      )
    }
    if (!this.argumentsOf(entry).includes(argument)) {
      throw McpError.invalidParams(`Invalid params: '${argument}' is not an argument to complete`)
    }
    const source = entry.completions.get(argument)
    if (!source) return { values: [] }
    if ('values' in source) return this.capped({ values: matching(source.values, value) })
    const result = await this.call(source.member, [value, { argument, arguments: args }], container)
    return this.capped(this.completion(result, source.member))
  }

  private completion(value: unknown, member: Member<'completion'>): IMcpCompletion {
    const completion: IMcpCompletion = Array.isArray(value)
      ? { values: value }
      : (value as IMcpCompletion)
    if (
      !completion ||
      !Array.isArray(completion.values) ||
      !completion.values.every((v) => typeof v === 'string')
    ) {
      throw new Error(
        `${this.where(member)} must return string[] or { values: string[], total?, hasMore? }`,
      )
    }
    return withoutUndefined({
      values: completion.values,
      total: completion.total,
      hasMore: completion.hasMore,
    })
  }

  /** At most 100 values; the rest are announced with `total` and `hasMore`. */
  private capped(completion: IMcpCompletion): IMcpCompletion {
    if (completion.values.length <= MAX_COMPLETION_VALUES) return completion
    return {
      values: completion.values.slice(0, MAX_COMPLETION_VALUES),
      total: Math.max(completion.total ?? 0, completion.values.length),
      hasMore: true,
    }
  }

  /** Validators of the method's model parameter; undefined for none or a plain record. */
  private modelInfo(
    member: IMcpMemberMetadata,
    validation: ValidationMetadataStore,
  ): IModelValidatorsInfo<any> | undefined {
    const type = member.paramType
    if (!type || PLAIN_TYPES.has(type)) return undefined
    return validation.getModelValidatorsInfo(type as IConstructor<any>)
  }

  /**
   * One page of `resources/list`: the fixed resources first (`fixed`, with
   * their TTL), then every `@mcpResourceList` in declaration order, page by
   * page. A page ends where a list hands out a cursor, or after a list that
   * produced items. The page's TTL is the shortest of what it holds.
   */
  async listResources(
    cursor: unknown,
    fixed: { resources: IMcpResource[]; ttlMs: number },
    container: DependencyContainer,
  ): Promise<IMcpListResourcesPage> {
    let { index, inner } =
      cursor === undefined ? { index: -1, inner: undefined } : this.decodeCursor(cursor)
    const resources: IMcpResource[] = []
    let ttlMs = Infinity
    if (index === -1) {
      resources.push(...fixed.resources)
      if (fixed.resources.length > 0) ttlMs = fixed.ttlMs
      index = 0
    }
    for (; index < this.listEntries.length; index++, inner = undefined) {
      const entry = this.listEntries[index]
      const page = await this.runList(entry, inner, container)
      resources.push(...page.resources)
      ttlMs = Math.min(ttlMs, Math.max(0, entry.member.options.ttlMs ?? 0))
      if (page.nextCursor !== undefined) {
        return {
          resources,
          nextCursor: encodeListCursor(entry.member.functionName, page.nextCursor),
          ttlMs,
        }
      }
      const following = this.listEntries[index + 1]
      if (resources.length > 0 && following) {
        return { resources, nextCursor: encodeListCursor(following.member.functionName), ttlMs }
      }
    }
    return { resources, ttlMs: ttlMs === Infinity ? fixed.ttlMs : ttlMs }
  }

  private decodeCursor(cursor: unknown): { index: number; inner?: string } {
    if (typeof cursor === 'string') {
      try {
        const { l, c } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf-8'))
        const index = this.listEntries.findIndex((entry) => entry.member.functionName === l)
        if (index >= 0 && (c === undefined || typeof c === 'string')) return { index, inner: c }
      } catch {
        // not one of ours
      }
    }
    throw McpError.invalidParams('Invalid params: unknown cursor')
  }

  private async runList(
    entry: IListEntry,
    cursor: string | undefined,
    container: DependencyContainer,
  ): Promise<{ resources: IMcpResource[]; nextCursor?: string }> {
    const { pageSize = DEFAULT_PAGE_SIZE, entry: toEntry } = entry.member.options
    const value: any = await this.call(
      entry.member,
      [cursor === undefined ? { limit: pageSize } : { limit: pageSize, cursor }],
      container,
    )
    const page = Array.isArray(value) ? { items: value } : value
    if (!page || !Array.isArray(page.items)) {
      throw new Error(
        `${this.where(entry.member)} must return a page { items, nextCursor? } or an array`,
      )
    }
    const nextCursor = page.nextCursor ?? undefined
    if (nextCursor !== undefined && typeof nextCursor !== 'string') {
      throw new Error(`${this.where(entry.member)} returned a nextCursor that is not a string`)
    }
    return {
      resources: page.items.map((item: unknown) =>
        this.listed(entry, toEntry ? toEntry(item) : (item as IMcpResourceListEntry)),
      ),
      nextCursor,
    }
  }

  private listed(entry: IListEntry, listed: IMcpResourceListEntry): IMcpResource {
    const { template, definition } = entry.template
    let uri: string
    if (listed && typeof listed.params === 'object' && listed.params !== null) {
      try {
        uri = template.expand(listed.params)
      } catch (err) {
        throw new Error(`${this.where(entry.member)}: ${(err as Error).message}`)
      }
    } else if (listed && typeof listed.uri === 'string') {
      if (!template.match(listed.uri)) {
        throw new Error(
          `${this.where(entry.member)} listed '${listed.uri}', which does not match '${template.template}'`,
        )
      }
      uri = listed.uri
    } else {
      throw new Error(
        `${this.where(entry.member)} listed an item without params or uri${entry.member.options.entry ? '' : ' (map items with the entry option)'}`,
      )
    }
    return withoutUndefined({
      uri,
      name: listed.name ?? uri,
      title: listed.title,
      description: listed.description,
      mimeType: listed.mimeType ?? definition.mimeType,
      size: listed.size,
      annotations: listed.annotations ?? definition.annotations,
      icons: listed.icons ?? definition.icons,
    })
  }

  /** Read `uri`: an exact `@mcpResource` first, then the first template it matches. */
  async read(uri: string, container: DependencyContainer): Promise<IMcpReadResult> {
    const resource = this.resourceEntries.get(uri)
    if (resource) {
      const value = await this.call(resource.member, [], container)
      return this.contents(uri, value, resource.member.options.mimeType, resource.member)
    }
    for (const entry of this.templateEntries) {
      const variables = entry.template.match(uri)
      if (!variables) continue
      const arg = entry.params ? this.parse(entry.params, variables, uri) : variables
      const value = await this.call(entry.member, [arg], container)
      return this.contents(uri, value, entry.member.options.mimeType, entry.member)
    }
    throw McpError.resourceNotFound(uri)
  }

  async getPrompt(
    name: string,
    args: Record<string, unknown>,
    container: DependencyContainer,
  ): Promise<IMcpPromptResult> {
    const entry = this.promptEntries.get(name)
    if (!entry) {
      throw McpError.invalidParams(`Unknown prompt: ${name}`)
    }
    for (const [key, value] of Object.entries(args)) {
      if (typeof value !== 'string') {
        throw McpError.invalidParams(`Invalid params: prompt argument '${key}' must be a string`)
      }
    }
    const arg = entry.args
      ? this.parse(entry.args, args as Record<string, string>)
      : entry.member.paramType
        ? args
        : undefined
    const value = await this.call(entry.member, [arg], container)
    return withoutUndefined({
      description: entry.definition.description,
      messages: this.messages(value, entry.member),
    })
  }

  /** Coerce string inputs to the model's declared types and validate them. */
  private parse(info: IModelValidatorsInfo<any>, raw: Record<string, string>, uri?: string) {
    const coerced: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(raw)) {
      coerced[key] = coerceString(value, typeOf(info, key))
    }
    const { value, error } = validateModel(coerced, info)
    if (error) {
      const issues = flattenValidationError(error)
      // Clients show the message, not `data`: say what is wrong in it.
      const detail = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
      throw new McpError({
        code: MCP_ERROR.invalidParams,
        message: uri ? 'Resource not found' : `Invalid params: invalid prompt arguments: ${detail}`,
        data: uri ? { uri, issues } : { issues },
      })
    }
    return value
  }

  /**
   * Run the method on a per-request instance of the server class. A 4xx
   * `CustomError` from the method (not found, bad input) is the client's
   * problem and answers `-32602`; anything else is an internal error.
   */
  private async call(
    member: IMcpMemberMetadata,
    args: unknown[],
    container: DependencyContainer,
  ): Promise<unknown> {
    const instance = container.resolve<any>(this.serverConstructor)
    try {
      return await instance[member.functionName](...args)
    } catch (err: any) {
      const status = typeof err?.httpCode === 'number' ? err.httpCode : undefined
      if (!(err instanceof McpError) && status !== undefined && status >= 400 && status < 500) {
        throw McpError.invalidParams(err instanceof Error ? err.message : 'Invalid params')
      }
      throw err
    }
  }

  private contents(
    uri: string,
    value: unknown,
    mimeType: string | undefined,
    member: Member<'resource'> | Member<'template'>,
  ): IMcpReadResult {
    const ttlMs = Math.max(0, member.options.ttlMs ?? 0)
    if (value === null || value === undefined) {
      throw McpError.resourceNotFound(uri)
    }
    if (value instanceof McpResourceContents) {
      return { contents: value.resolve(uri, mimeType), ttlMs }
    }
    if (typeof value === 'string') {
      return { contents: [{ uri, mimeType: mimeType ?? 'text/plain', text: value }], ttlMs }
    }
    if (value instanceof Uint8Array) {
      return {
        contents: [
          {
            uri,
            mimeType: mimeType ?? 'application/octet-stream',
            blob: Buffer.from(value).toString('base64'),
          },
        ],
        ttlMs,
      }
    }
    return {
      contents: [
        {
          uri,
          mimeType: mimeType ?? 'application/json',
          text: JSON.stringify(value),
        },
      ],
      ttlMs,
    }
  }

  private messages(value: unknown, member: IMcpMemberMetadata): IMcpPromptMessage[] {
    const blocks = (content: unknown): IMcpContentBlock[] | undefined =>
      typeof content === 'string'
        ? [{ type: 'text', text: content }]
        : content instanceof McpContent
          ? content.blocks
          : typeof content === 'object' && content !== null && 'type' in content
            ? [content as IMcpContentBlock]
            : undefined

    const direct = blocks(value)
    if (direct) {
      return direct.map((content) => ({ role: 'user', content }))
    }
    if (Array.isArray(value)) {
      return value.flatMap((message) => {
        const role = message?.role
        const content = blocks(message?.content)
        if ((role !== 'user' && role !== 'assistant') || !content) {
          throw new Error(
            `${this.where(member)} returned an invalid prompt message: expected { role: 'user' | 'assistant', content }`,
          )
        }
        return content.map((block) => ({ role, content: block }))
      })
    }
    throw new Error(
      `${this.where(member)} must return a string, McpContent or a list of { role, content } messages`,
    )
  }
}
