import { Container, injectable } from '@/core/injection'
import {
  type IMindset,
  type IMindsetIdentity,
  IMindsetModelKind,
  IMindsetModelRef,
  IMindsetModels,
  Mindset,
} from './IMindset'

import { MindsetMetadataStore } from './metadata/MindsetMetadataStore'
import {
  IMindsetCacheConfig,
  mindsetToolClasses,
  normalizeMindsetCache,
} from './metadata/mindsets/IMindsetConfig'
import { ILoadedMindset, MindsetCache } from './MindsetCache'
import { CurrentBehavior } from '@/feature/behavior/CurrentBehavior'
import { DescriptionMetadataStore } from '@/core/description'
import { IToolSchema, ToolInvoker, ToolMetadataStore } from '@/feature/tool'
import { checkOptionalTools, toolsTurnedOff } from '@/feature/tool/optionalTools'
import { toolNotAllowed } from '@/feature/tool/toolNotAllowed'
import {
  IMindsetAgentTools,
  IMindsetAgentToolsProvider,
  MINDSET_AGENT_TOOLS_PROVIDER,
} from './IMindsetAgentToolsProvider'

const MODEL_KIND_FALLBACK: Partial<Record<IMindsetModelKind, IMindsetModelKind>> = {
  visionLlm: 'llm',
  audioLlm: 'llm',
}

@injectable()
export class MindsetOperator {
  private metadata: ReturnType<MindsetMetadataStore['getMindsetInfo']>
  private toolInvoker: ToolInvoker
  /** Agents this mindset may call autonomously, exposed as tools (if any). */
  private agentToolset?: IMindsetAgentTools
  /** The names of the tools and agents that `enabledTools()` turns on. */
  private optional = new Set<string>()
  private cacheConfig?: IMindsetCacheConfig
  /** With `@mindset({ behavior })`: what a user chose, the tools that are on included. */
  private behavior?: CurrentBehavior<object>
  /** Per-operator memo: one `describe()`+`models()` per message, across round-trips. */
  private loaded?: Promise<ILoadedMindset>

  constructor(
    private mindset: Mindset,
    container: Container,
    metadataStore: MindsetMetadataStore,
    toolMetadataStore: ToolMetadataStore,
    descriptionStore: DescriptionMetadataStore,
    private cache: MindsetCache,
  ) {
    this.metadata = metadataStore.getMindsetInfo(this.mindset.constructor as any)
    this.cacheConfig = normalizeMindsetCache(this.metadata.config?.cache)
    if (this.metadata.config?.behavior) this.behavior = container.resolve(CurrentBehavior)
    this.checkCache()

    const toolClasses = mindsetToolClasses(this.metadata.config)
    const { agents = [], optionalTools = [], optionalAgents = [] } = this.metadata.config ?? {}
    checkOptionalTools(this.mindset, toolClasses, {
      tools: optionalTools,
      count: optionalTools.length + optionalAgents.length,
      inBehavior: this.behavior !== undefined,
    })
    this.toolInvoker = new ToolInvoker(
      [...toolClasses, ...optionalTools],
      container,
      toolMetadataStore,
      descriptionStore,
    )

    if (agents.length + optionalAgents.length > 0) {
      // Reserve the module tool names so an agent tool can never shadow a real
      // `@tools` function. The provider is registered by the agent feature (which
      // is loaded, since declaring agents means importing agent classes).
      const reserved = new Set(this.toolInvoker.schema().map((t) => t.name))
      const provider = container.resolve<IMindsetAgentToolsProvider>(MINDSET_AGENT_TOOLS_PROVIDER)
      this.agentToolset = provider.create([...agents, ...optionalAgents], container, reserved)
    }

    if (optionalTools.length + optionalAgents.length > 0) {
      // Throws if two tools have one name, on or off: otherwise it would happen
      // the day a user turned the second one on, and stop their assistant.
      this.tools()
      const optionalToolFunctions = optionalTools.flatMap(
        (ctor) => toolMetadataStore.getToolClassInfo(ctor).functions,
      )
      const agentTools = this.agentToolset?.schema() ?? [] // in the order given: optional ones last
      this.optional = new Set(
        [...optionalToolFunctions, ...agentTools.slice(agents.length)].map(({ name }) => name),
      )
    }
  }

  /**
   * Load the mindset's persona + models. Memoized per operator (so a message's
   * many model round-trips run `describe()`/`models()` once), and — when the
   * mindset opts in via `@mindset({ cache })` — reused process-globally per
   * mindset class (and `cacheKey()`) through {@link MindsetCache}, honoring
   * `revalidate`.
   */
  private load(): Promise<ILoadedMindset> {
    if (this.loaded) return this.loaded
    this.loaded = this.doLoad()
    return this.loaded
  }

  private async doLoad(): Promise<ILoadedMindset> {
    const cls = this.mindset.constructor
    const key = this.cacheConfig && (await this.cacheKey())
    if (this.cacheConfig) {
      const cached = this.cache.get(cls, key)
      if (cached && !this.isStale(cached)) return cached
    }
    const [description, models, enabledTools] = await Promise.all([
      this.mindset.describe(),
      this.mindset.models(),
      this.optional.size > 0 ? this.enabledTools() : undefined,
    ])
    const loaded: ILoadedMindset = { description, models, enabledTools, generatedAt: Date.now() }
    if (this.cacheConfig) this.cache.set(cls, loaded, key)
    return loaded
  }

  /** What a user chose must not be given to another: whose it is, only the app knows. */
  private checkCache(): void {
    const { userKeys = [], optionalTools = [], optionalAgents = [] } = this.metadata.config ?? {}
    const isChosen = userKeys.length + optionalTools.length + optionalAgents.length > 0
    if (!this.cacheConfig || !isChosen || this.behavior) return
    if ((this.mindset as IMindset).cacheKey) return
    throw new Error(
      `${this.mindset.constructor.name}: with cache, and keys or tools that each user chooses, ` +
        'it needs cacheKey(): without it, the ones of the first user would serve everybody',
    )
  }

  private async cacheKey(): Promise<string | undefined> {
    const key = await (this.mindset as IMindset).cacheKey?.()
    if (!this.behavior) return key
    // Without it, everybody would get the behavior that was read first.
    return JSON.stringify([this.behavior.cacheKey(), key])
  }

  /** Async, so that one that throws does not leave the promises next to it with nobody waiting. */
  private async enabledTools(): Promise<string[] | undefined> {
    if (this.behavior) return this.behavior.enabledTools()
    return (this.mindset as IMindset).enabledTools?.()
  }

  private isStale(loaded: ILoadedMindset): boolean {
    const ttl = this.cacheConfig?.revalidate
    return ttl != null && Date.now() - loaded.generatedAt >= ttl * 1000
  }

  async identity(): Promise<IMindsetIdentity> {
    return (await this.load()).description.identity
  }

  async models(): Promise<IMindsetModels> {
    return (await this.load()).models
  }

  async resolveModels<K extends IMindsetModelKind>(
    kind: K,
  ): Promise<NonNullable<IMindsetModels[K]>> {
    const models: Partial<Record<IMindsetModelKind, IMindsetModelRef[]>> = await this.models()
    const fallbackKind = MODEL_KIND_FALLBACK[kind]
    const declared = models[kind]?.length ? models[kind] : fallbackKind && models[fallbackKind]
    return (declared ?? []) as NonNullable<IMindsetModels[K]>
  }

  async systemPrompt(): Promise<string> {
    const description = (await this.load()).description
    let { context, skills, limits, workflow } = description
    const identity = description.identity

    const language = identity.language.replaceAll('#', ' ')
    const name = identity.name.replaceAll('#', ' ')
    const personality = identity.personality ? identity.personality.replaceAll('#', ' ') : null

    context = context.replaceAll('#', ' ')
    skills = skills.replaceAll('#', ' ')
    limits = limits.replaceAll('#', ' ')
    workflow = workflow.replaceAll('#', ' ')

    const systemPrompt = `
      # System Instructions
      you should act as a assistant.
      your main language is ${language}.
      your name is ${name}.

      ${personality ? '## Personality (in your main language) \n' + personality : ''}

      ## Context (in your main language)
      ${context}

      ## Skills (in your main language)
      ${skills}

      ## Workflow (in your main language)
      ${workflow}

      ## System limitations (in your main language)
      ${limits}

      ## Chat memory
      Next you will receive a chat history,
      you should use this information to answer the user.
    `
    return systemPrompt
  }

  /** Every tool of the mindset, the optional ones that are off included. */
  tools(): IToolSchema[] {
    const toolSchemas = this.toolInvoker.schema()
    if (!this.agentToolset) return toolSchemas
    return [...toolSchemas, ...this.agentToolset.schema()]
  }

  /** The tools to show to the model: {@link tools} without the ones that are off. */
  async offeredTools(): Promise<IToolSchema[]> {
    const off = await this.turnedOff()
    return this.tools().filter((tool) => !off.has(tool.name))
  }

  private async turnedOff(): Promise<Set<string>> {
    if (this.optional.size === 0) return this.optional
    const { enabledTools } = await this.load()
    return toolsTurnedOff(
      this.mindset,
      { all: this.tools(), optional: this.optional },
      enabledTools,
    )
  }

  async callFunction(name: string, params: string): Promise<string> {
    if ((await this.turnedOff()).has(name)) return toolNotAllowed(name).text
    if (this.agentToolset?.has(name)) return this.agentToolset.call(name, params)
    return this.toolInvoker.call(name, params)
  }
}
