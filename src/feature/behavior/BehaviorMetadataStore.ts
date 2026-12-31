import type { IConstructor } from '@/core/generics'
import { singleton } from '@/core/injection'
import type { IMindset } from '@/feature/mindset'
import type { IBehaviorConfig } from './IBehaviorConfig'

export interface IBehaviorMetadata extends IBehaviorConfig {
  mindset: IConstructor<IMindset>
}

/**
 * The `behavior` of each `@mindset`.
 *
 * @internal
 */
@singleton()
export class BehaviorMetadataStore {
  private behaviors = new Map<Function, IBehaviorMetadata>()

  save(mindset: IConstructor<IMindset>, config: IBehaviorConfig): void {
    this.behaviors.set(mindset, { ...config, mindset })
  }

  of(mindset: Function): IBehaviorMetadata | undefined {
    return this.behaviors.get(mindset)
  }

  /** By the name that is stored. Throws if the code has it no more. */
  require(name: string): IBehaviorMetadata {
    const found = this.getAll().find((behavior) => behavior.name === name)
    if (!found) throw new Error(`No @mindset has a behavior called '${name}'`)
    return found
  }

  getAll(): IBehaviorMetadata[] {
    return [...this.behaviors.values()]
  }
}
