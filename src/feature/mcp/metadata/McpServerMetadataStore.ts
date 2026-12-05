import { type IConstructor } from '@/core/generics'
import { singleton } from '@/core/injection'
import { type IMcpLiveTiming, type McpToolVisibility } from '../app/appProtocol'
import { type WidgetComponent } from '../app/widget'
import {
  type IMcpPromptOptions,
  type IMcpResourceListOptions,
  type IMcpResourceOptions,
  type IMcpResourceTemplateOptions,
} from './IMcpMemberOptions'
import { type IMcpServerConfig } from './IMcpServerConfig'

export interface IMcpServerMetadata {
  constructor: IConstructor<any>
  config: IMcpServerConfig
}

/** A resource, resource template or prompt method of an `@mcpServer` class. */
export type IMcpMemberMetadata = {
  constructor: Function
  functionName: string
  /** Type of the method's single parameter, if any. */
  paramType?: Function
} & (
  | { kind: 'resource'; options: IMcpResourceOptions }
  | { kind: 'template'; options: IMcpResourceTemplateOptions }
  | { kind: 'list'; options: IMcpResourceListOptions & { template: string } }
  | { kind: 'prompt'; options: IMcpPromptOptions }
  | { kind: 'completion'; options: { refs: { target: string; argument: string }[] } }
)

/** A tool function linked to a widget with `@mcpWidget`. */
export interface IMcpToolWidgetMetadata {
  toolConstructor: Function
  functionName: string
  widget: WidgetComponent
  visibility?: McpToolVisibility[]
  /** Set by `@mcpWidget(…, { live })`. */
  live?: IMcpLiveTiming
}

function classHierarchy(ctor: Function): Function[] {
  const classes: Function[] = []
  for (let cls: any = ctor; cls && cls !== Object && cls !== Function.prototype;) {
    classes.unshift(cls)
    cls = Object.getPrototypeOf(cls)
  }
  return classes
}

/** Registry of `@mcpServer` classes and their resource/prompt methods. */
@singleton()
export class McpServerMetadataStore {
  private readonly servers = new Map<Function, IMcpServerMetadata>()
  private readonly members = new Map<Function, Map<string, IMcpMemberMetadata>>()
  private readonly toolWidgets = new Map<Function, Map<string, IMcpToolWidgetMetadata>>()
  private readonly toolScopes = new Map<Function, Map<string, string[]>>()

  saveToolScopes(metadata: { toolConstructor: Function; functionName: string; scopes: string[] }) {
    let classScopes = this.toolScopes.get(metadata.toolConstructor)
    if (!classScopes) {
      this.toolScopes.set(metadata.toolConstructor, (classScopes = new Map()))
    }
    const previous = classScopes.get(metadata.functionName) ?? []
    classScopes.set(metadata.functionName, [...new Set([...previous, ...metadata.scopes])])
  }

  /** Scopes declared with `@mcpScopes` per tool function of a `@tools` class. */
  getToolScopes(toolCtor: Function): Map<string, string[]> {
    const byName = new Map<string, string[]>()
    for (const cls of classHierarchy(toolCtor)) {
      for (const [name, scopes] of this.toolScopes.get(cls) ?? []) {
        byName.set(name, scopes)
      }
    }
    return byName
  }

  saveToolWidget(metadata: IMcpToolWidgetMetadata): void {
    let classWidgets = this.toolWidgets.get(metadata.toolConstructor)
    if (!classWidgets) {
      this.toolWidgets.set(metadata.toolConstructor, (classWidgets = new Map()))
    }
    classWidgets.set(metadata.functionName, metadata)
  }

  /** Widgets linked to the tool functions of a `@tools` class (inherited ones included). */
  getToolWidgets(toolCtor: Function): Map<string, IMcpToolWidgetMetadata> {
    const byName = new Map<string, IMcpToolWidgetMetadata>()
    for (const cls of classHierarchy(toolCtor)) {
      for (const [name, metadata] of this.toolWidgets.get(cls) ?? []) {
        byName.set(name, metadata)
      }
    }
    return byName
  }

  saveMemberMetadata(metadata: IMcpMemberMetadata): void {
    let classMembers = this.members.get(metadata.constructor)
    if (!classMembers) {
      this.members.set(metadata.constructor, (classMembers = new Map()))
    }
    const previous = classMembers.get(metadata.functionName)
    if (previous?.kind === 'completion' && metadata.kind === 'completion') {
      // Stacked @mcpCompletion: one method completing several arguments.
      metadata = {
        ...metadata,
        options: { refs: [...previous.options.refs, ...metadata.options.refs] },
      }
    }
    classMembers.set(metadata.functionName, metadata)
  }

  /**
   * Resource, template and prompt methods of a server class, base classes
   * first; a subclass method with the same name replaces the inherited one.
   */
  getMembers(ctor: IConstructor<any>): IMcpMemberMetadata[] {
    const byName = new Map<string, IMcpMemberMetadata>()
    for (const cls of classHierarchy(ctor)) {
      for (const [name, member] of this.members.get(cls) ?? []) {
        byName.delete(name)
        byName.set(name, member)
      }
    }
    return [...byName.values()]
  }

  saveServerMetadata(metadata: IMcpServerMetadata): void {
    this.servers.set(metadata.constructor, metadata)
  }

  getServerMetadata(ctor: IConstructor<any>): IMcpServerMetadata {
    const metadata = this.servers.get(ctor)
    if (!metadata) {
      throw new Error(`${ctor.name} should be decorated with @mcpServer`)
    }
    return metadata
  }

  getAllMcpServerConstructors(): IConstructor<any>[] {
    return [...this.servers.keys()] as IConstructor<any>[]
  }
}
