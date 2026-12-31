import { type IConstructor } from '@/core/generics'

export interface IAgentConfig {
  /** `@tools` classes this agent may call. */
  tools?: IConstructor<any>[]
  /**
   * `@tools` classes whose functions are off until `enabledTools()` names them:
   * what each user may turn on in their own agent. List them for a form with the
   * injectable `ToolCatalog`.
   */
  optionalTools?: IConstructor<any>[]
  /** What people see as the agent's name, where they choose it (`ToolCatalog`). */
  title?: string
  /**
   * Short, action-oriented description shown to a mindset's model when this
   * agent is exposed as a callable tool (via `@mindset({ agents })`). Tells the
   * mindset *when* to delegate to the agent. A per-binding `description`
   * overrides this.
   */
  description?: string
}
