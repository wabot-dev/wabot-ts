import { Entity, IEntityData } from '@/core/entity'

/** What answers the calls: a copy of the version, so that a call reads one record. */
export interface IPublishedBehavior {
  version: number
  values: Record<string, any>
  tools: string[]
}

export interface IBehaviorData extends IEntityData {
  of: string
  latestVersion: number
  published?: IPublishedBehavior
  metadata: Record<string, string>
}

/** How a user wants a mindset to behave, through its versions. Change it through `Behaviors`. */
export class Behavior extends Entity<IBehaviorData> {
  /** The `name` of the `@mindset({ behavior })`. */
  get of(): string {
    return this.data.of
  }

  /** The last one that was saved. */
  get latestVersion(): number {
    return this.data.latestVersion
  }

  /** The one that answers. `undefined` if none was published yet: nobody is answered. */
  get publishedVersion(): number | undefined {
    return this.data.published?.version
  }

  /** The app's links to its own data (a team, the key that pays). */
  get metadata(): Record<string, string> {
    return this.data.metadata
  }

  /** @internal */
  get published(): IPublishedBehavior | undefined {
    return this.data.published
  }

  /** @internal */
  publish({ version, values, tools }: IPublishedBehavior): void {
    this.data.published = { version, values, tools }
  }

  /** @internal */
  setLatestVersion(version: number): void {
    this.data.latestVersion = version
  }

  /** @internal */
  setMetadata(metadata: Record<string, string>): void {
    this.data.metadata = metadata
  }
}
