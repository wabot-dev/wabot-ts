import { Container, injectable } from '@/core/injection'
import { IConstructor } from '@/core/generics'
import { DescriptionMetadataStore } from '@/core/description'
import { ValidationMetadataStore } from '@/core/validation'
import { ChatAdapter } from '@/feature/chat-bot'
import { IMindsetModelKind, IMindsetModelRef, IMindsetModels } from '@/feature/mindset'
import { IToolInvokerOptions, IToolSchema, ToolInvoker, ToolMetadataStore } from '@/feature/tool'
import { checkOptionalTools, toolsTurnedOff } from '@/feature/tool/optionalTools'
import { Agent, type IAgent } from './IAgent'
import { AgentMetadataStore } from './AgentMetadataStore'
import { AgentSession, IAgentBudget } from './AgentSession'

const MODEL_KIND_FALLBACK: Partial<Record<IMindsetModelKind, IMindsetModelKind>> = {
  visionLlm: 'llm',
  audioLlm: 'llm',
}

export interface IAgentSessionOptions {
  /** Initial context prepended to the agent's instructions. */
  context?: string
  /** Token / step limits for turns in this session. */
  budget?: IAgentBudget
  /** Tool gating for this session (allow / deny / mindset exposure). */
  toolPolicy?: IToolInvokerOptions
}

/**
 * Runtime for a single concrete {@link Agent}, resolved with the agent bound in
 * a DI (child) container. Turns the agent's instructions + `@tools` into
 * {@link AgentSession}s.
 */
@injectable()
export class AgentOperator {
  private toolClasses: IConstructor<any>[]
  /** Set when there are tools that `enabledTools()` turns on. */
  private optional?: { all: IToolSchema[]; optional: Set<string> }

  constructor(
    private agent: Agent,
    private container: Container,
    agentMetadataStore: AgentMetadataStore,
    private toolMetadataStore: ToolMetadataStore,
    private descriptionStore: DescriptionMetadataStore,
    private validationStore: ValidationMetadataStore,
    private adapter: ChatAdapter,
  ) {
    const meta = agentMetadataStore.getAgentInfo(this.agent.constructor as any)
    const { tools = [], optionalTools = [] } = meta.config ?? {}
    checkOptionalTools(this.agent, tools, { tools: optionalTools, count: optionalTools.length })
    this.toolClasses = [...tools, ...optionalTools]
    if (optionalTools.length > 0) {
      this.optional = {
        // Throws if two tools have one name, on or off (see MindsetOperator).
        all: this.toolInvoker(this.toolClasses).schema(),
        optional: new Set(
          this.toolInvoker(optionalTools)
            .schema()
            .map((tool) => tool.name),
        ),
      }
    }
  }

  private toolInvoker(tools: IConstructor<any>[], options: IToolInvokerOptions = {}): ToolInvoker {
    return new ToolInvoker(
      tools,
      this.container,
      this.toolMetadataStore,
      this.descriptionStore,
      options,
    )
  }

  /** The tools of one turn: what the policy lets through, without the ones that are off. */
  private async offeredTools(policy: IToolInvokerOptions = {}): Promise<ToolInvoker> {
    if (!this.optional) return this.toolInvoker(this.toolClasses, policy)
    const enabled = await (this.agent as IAgent).enabledTools?.()
    const off = toolsTurnedOff(this.agent, this.optional, enabled)
    return this.toolInvoker(this.toolClasses, { ...policy, deny: [...(policy.deny ?? []), ...off] })
  }

  instructions(): Promise<string> {
    return this.agent.instructions()
  }

  models(): Promise<IMindsetModels> {
    return this.agent.models()
  }

  async resolveModels(kind: IMindsetModelKind): Promise<IMindsetModelRef[]> {
    const models = await this.models()
    const direct = models[kind]
    if (direct && direct.length > 0) return direct
    const fallbackKind = MODEL_KIND_FALLBACK[kind]
    if (fallbackKind) {
      const fallback = models[fallbackKind]
      if (fallback && fallback.length > 0) return fallback
    }
    return []
  }

  session(options: IAgentSessionOptions = {}): AgentSession {
    return new AgentSession(
      {
        instructions: () => this.instructions(),
        resolveModels: (kind) => this.resolveModels(kind),
        adapter: this.adapter,
        toolInvoker: () => this.offeredTools(options.toolPolicy),
        validationStore: this.validationStore,
        descriptionStore: this.descriptionStore,
      },
      { context: options.context, budget: options.budget },
    )
  }
}
