import { DescriptionMetadataStore } from '@/core/description'
import { CustomError } from '@/core/error'
import { IConstructor } from '@/core/generics'
import { Container, injectable } from '@/core/injection'
import { IMindset, MindsetMetadataStore } from '@/feature/mindset'
import { IToolHints, IToolSchema, ToolInvoker, ToolMetadataStore } from '@/feature/tool'
import { AgentFactory } from './AgentFactory'
import { AgentMetadataStore } from './AgentMetadataStore'
import { IAgent } from './IAgent'
import { MindsetAgentToolset } from './MindsetAgentToolset'

/** A tool or agent that a user may turn on. */
export interface IToolOption {
  /** Stable: store this, and return it from `enabledTools()`. */
  name: string
  /** What people read: `@toolOptions({ title })` or `@agent({ title })`, else the name. */
  title: string
  /** What the model reads to decide when to use it. */
  description: string
  kind: 'tool' | 'agent'
  /** What it does to the data, from `@toolOptions`, such as `readOnly`. */
  hints?: IToolHints
}

/**
 * What each user may turn on in a mindset (`optionalTools`, `optionalAgents`) or
 * in an agent (`optionalTools`): to paint the form, and to check what comes back
 * before storing it.
 *
 * ```ts
 * constructor(private catalog: ToolCatalog) {}
 * this.catalog.options(AssistantMindset) // [{ name, title, description, kind }]
 * this.catalog.assertOffered(AssistantMindset, request.tools)
 * ```
 */
@injectable()
export class ToolCatalog {
  constructor(
    private container: Container,
    private mindsets: MindsetMetadataStore,
    private agents: AgentMetadataStore,
    private tools: ToolMetadataStore,
    private descriptions: DescriptionMetadataStore,
  ) {}

  options(owner: IConstructor<IMindset> | IConstructor<IAgent>): IToolOption[] {
    const mindset = this.mindsets.findMindsetMetadata(owner)
    const agent = this.agents.findAgentMetadata(owner)
    if (!mindset && !agent) throw new Error(`${owner.name} has no @mindset or @agent`)

    const { optionalTools = [] } = mindset?.config ?? agent?.config ?? {}
    const tools = new ToolInvoker(optionalTools, this.container, this.tools, this.descriptions)
    const agents = new MindsetAgentToolset(
      mindset?.config?.optionalAgents ?? [],
      new AgentFactory(this.container),
      this.agents,
    )
    return [
      ...tools.schema().map((tool) => toOption(tool, 'tool')),
      ...agents.schema().map((tool) => toOption(tool, 'agent')),
    ]
  }

  /** Throw a 400 (`TOOL_NOT_OFFERED`) unless a user may turn on all of these. */
  assertOffered(owner: IConstructor<IMindset> | IConstructor<IAgent>, names: string[]): void {
    const offered = new Set(this.options(owner).map((option) => option.name))
    const refused = names.filter((name) => !offered.has(name))
    if (refused.length === 0) return
    throw new CustomError({
      httpCode: 400,
      code: 'TOOL_NOT_OFFERED',
      message: `Not offered: ${refused.map((name) => `'${name}'`).join(', ')}`,
      info: { names: refused },
    })
  }
}

function toOption(tool: IToolSchema, kind: IToolOption['kind']): IToolOption {
  const { name, title, description, hints } = tool
  return { name, title: title ?? name, description, kind, ...(hints ? { hints } : {}) }
}
