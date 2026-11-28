import { DescriptionMetadataStore } from '@/core/description'
import { type IConstructor } from '@/core/generics'
import { type DependencyContainer } from '@/core/injection'
import {
  flattenValidationError,
  type IModelValidatorsInfo,
  validateModel,
  ValidationMetadataStore,
} from '@/core/validation'
import { McpContent, McpResourceContents } from './McpContent'
import { McpError } from './McpError'
import { type IMcpMemberMetadata, McpServerMetadataStore } from './metadata'
import {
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

interface IResourceEntry {
  member: Member<'resource'>
  definition: IMcpResource
}

interface ITemplateEntry {
  member: Member<'template'>
  definition: IMcpResourceTemplate
  template: UriTemplate
  params?: IModelValidatorsInfo<any>
}

interface IPromptEntry {
  member: Member<'prompt'>
  definition: IMcpPrompt
  args?: IModelValidatorsInfo<any>
}

/** Parameter types reflected for plain values: the method gets the raw record. */
const PLAIN_TYPES = new Set<Function>([Object, String, Number, Boolean, Array])

export interface IMcpReadResult {
  contents: IMcpResourceContents[]
  ttlMs: number
}

export interface IMcpPromptResult {
  description?: string
  messages: IMcpPromptMessage[]
}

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

function typeOf(info: IModelValidatorsInfo<any>, property: string): string | undefined {
  return (info.properties[property]?.validators ?? []).find((v: any) => v?.typeDescriptor)
    ?.typeDescriptor
}

/**
 * The `@mcpResource`, `@mcpResourceTemplate` and `@mcpPrompt` methods of one
 * `@mcpServer` class: their definitions, built and checked once at startup,
 * and the calls that run them on a per-request instance of the server class.
 */
export class McpServerMembers {
  readonly resources: IMcpResource[]
  readonly resourceTemplates: IMcpResourceTemplate[]
  readonly prompts: IMcpPrompt[]

  private readonly resourceEntries = new Map<string, IResourceEntry>()
  private readonly templateEntries: ITemplateEntry[] = []
  private readonly promptEntries = new Map<string, IPromptEntry>()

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
      else this.addPrompt(member, validation, descriptions)
    }
    this.resources = [...this.resourceEntries.values()].map((e) => e.definition)
    this.resourceTemplates = this.templateEntries.map((e) => e.definition)
    this.prompts = [...this.promptEntries.values()].map((e) => e.definition)
  }

  get hasResources(): boolean {
    return this.resources.length > 0 || this.resourceTemplates.length > 0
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
      definition: withoutUndefined({
        name,
        title: member.options.title,
        description: member.options.description,
        icons: member.options.icons,
        arguments: promptArguments.length > 0 ? promptArguments : undefined,
      }),
    })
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

  /** Read `uri`: an exact `@mcpResource` first, then the first template it matches. */
  async read(uri: string, container: DependencyContainer): Promise<IMcpReadResult> {
    const resource = this.resourceEntries.get(uri)
    if (resource) {
      const value = await this.call(resource.member, undefined, container)
      return this.contents(uri, value, resource.member.options.mimeType, resource.member)
    }
    for (const entry of this.templateEntries) {
      const variables = entry.template.match(uri)
      if (!variables) continue
      const arg = entry.params ? this.parse(entry.params, variables, uri) : variables
      const value = await this.call(entry.member, arg, container)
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
    const value = await this.call(entry.member, arg, container)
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
      throw new McpError({
        code: MCP_ERROR.invalidParams,
        message: uri ? 'Resource not found' : 'Invalid params: invalid prompt arguments',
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
    arg: unknown,
    container: DependencyContainer,
  ): Promise<unknown> {
    const instance = container.resolve<any>(this.serverConstructor)
    try {
      return await instance[member.functionName](arg)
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
      contents: [{ uri, mimeType: mimeType ?? 'application/json', text: JSON.stringify(value) }],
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
