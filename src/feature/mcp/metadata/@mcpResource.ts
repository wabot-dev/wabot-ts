import { container } from '@/core/injection'
import {
  type IMcpPromptOptions,
  type IMcpResourceListOptions,
  type IMcpResourceOptions,
  type IMcpResourceTemplateOptions,
} from './IMcpMemberOptions'
import { type IMcpMemberMetadata, McpServerMetadataStore } from './McpServerMetadataStore'

function saveMember(
  target: object,
  propertyKey: string | symbol,
  member: Pick<IMcpMemberMetadata, 'kind' | 'options'>,
) {
  const functionName = propertyKey.toString()
  const paramTypes: unknown[] = Reflect.getMetadata('design:paramtypes', target, functionName) ?? []
  if (paramTypes.length > 1) {
    throw new Error(
      `${target.constructor.name}.${functionName}: MCP resource and prompt methods take at most one argument`,
    )
  }
  container.resolve(McpServerMetadataStore).saveMemberMetadata({
    constructor: target.constructor,
    functionName,
    paramType: typeof paramTypes[0] === 'function' ? (paramTypes[0] as Function) : undefined,
    ...member,
  } as IMcpMemberMetadata)
}

/**
 * A fixed resource served by an `@mcpServer` method. Return a string (text),
 * bytes (`Uint8Array`/`Buffer`, sent as base64), any other value (sent as
 * JSON), or `McpResourceContents` for full control. Return `null` when it
 * does not exist.
 *
 * ```typescript
 * @mcpResource({ uri: 'shop://catalog', description: 'Products for sale' })
 * catalog() { return this.products.all() }
 * ```
 */
export function mcpResource(options: IMcpResourceOptions) {
  return function (target: object, propertyKey: string | symbol) {
    saveMember(target, propertyKey, { kind: 'resource', options })
  }
}

/**
 * A family of resources addressed by an RFC 6570 URI template. The method
 * receives the template variables — typed and validated when its parameter
 * is a model class.
 *
 * ```typescript
 * @mcpResourceTemplate({ uriTemplate: 'shop://orders/{id}', mimeType: 'application/json' })
 * order(params: OrderUriParams) { return this.orders.find(params.id) }
 * ```
 */
export function mcpResourceTemplate(options: IMcpResourceTemplateOptions) {
  return function (target: object, propertyKey: string | symbol) {
    saveMember(target, propertyKey, { kind: 'template', options })
  }
}

/**
 * Lists the resources of an `@mcpResourceTemplate` (named by its method), so
 * they show up in `resources/list` — the user's orders, the files of a
 * project. The method receives `{ limit, cursor }` and returns a page
 * `{ items, nextCursor? }` (or a plain array): a repository's `findPage` /
 * paginated `find…By` answer as is. Each item is an `IMcpResourceListEntry`,
 * or anything `options.entry` maps to one. The framework builds the URIs
 * from the template and paginates `resources/list` across every list.
 *
 * ```typescript
 * @mcpResourceList('order', { entry: (o: Order) => ({ params: { id: o.id }, title: o.number }) })
 * orders(page: IPageOptions) {
 *   return this.orders.findByCustomerId(this.auth.require().userId, page)
 * }
 * ```
 */
export function mcpResourceList<T = any>(
  template: string,
  options: IMcpResourceListOptions<T> = {},
) {
  return function (target: object, propertyKey: string | symbol) {
    saveMember(target, propertyKey, { kind: 'list', options: { ...options, template } })
  }
}

/**
 * A prompt template served by an `@mcpServer` method — clients usually show
 * these as slash commands. Arguments come from the parameter's model class
 * (`@isString` + `@description` per property; prompt arguments are always
 * strings). Return a string (one user message), `McpContent`, or a list of
 * `{ role, content }` messages.
 *
 * ```typescript
 * @mcpPrompt({ description: 'Draft a reply to a customer' })
 * reply(args: ReplyArgs) { return `Draft a friendly reply to: ${args.message}` }
 * ```
 */
export function mcpPrompt(options: IMcpPromptOptions = {}) {
  return function (target: object, propertyKey: string | symbol) {
    saveMember(target, propertyKey, { kind: 'prompt', options })
  }
}
