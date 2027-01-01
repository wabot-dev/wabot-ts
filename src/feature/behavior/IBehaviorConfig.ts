import type { IConstructor } from '@/core/generics'
import type { IBehaviorTests } from './behaviorTests'

/** What users may change of how a mindset behaves. */
export interface IBehaviorConfig {
  /** Stable: it is stored with each behavior that is created. */
  name: string
  /**
   * What they may write or choose: a class with validators, as the arguments of
   * a tool. The mindset reads it with `CurrentBehavior`.
   */
  values: IConstructor<any>
  /** What each version must pass before it answers anybody: `behaviorTests(...)`. */
  tests: IBehaviorTests
}
