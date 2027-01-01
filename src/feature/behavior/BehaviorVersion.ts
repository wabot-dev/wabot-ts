import { Entity, IEntityData } from '@/core/entity'
import { type IBehaviorCase } from './behaviorTests'

export interface IBehaviorVersionData extends IEntityData {
  behaviorId: string
  version: number
  values: Record<string, any>
  tools: string[]
  cases: IBehaviorCase[]
  publishedAt?: number
}

/** What a user saved. It never changes: what is tested is what is published. */
export class BehaviorVersion extends Entity<IBehaviorVersionData> {
  get behaviorId(): string {
    return this.data.behaviorId
  }

  /** 1, 2, 3… in each behavior. */
  get version(): number {
    return this.data.version
  }

  /** What they wrote and chose. */
  get values(): Record<string, any> {
    return this.data.values
  }

  /** The names of the optional tools that are on. */
  get tools(): string[] {
    return this.data.tools
  }

  /** The cases that the user added to the tests. */
  get cases(): IBehaviorCase[] {
    return this.data.cases
  }

  /** When it first answered calls. Such a version can be restored without testing it again. */
  get publishedAt(): Date | undefined {
    return this.data.publishedAt === undefined ? undefined : new Date(this.data.publishedAt)
  }

  /** @internal */
  markPublished(): void {
    this.data.publishedAt ??= Date.now()
  }
}
