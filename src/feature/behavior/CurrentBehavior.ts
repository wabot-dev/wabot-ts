import { injectable } from '@/core/injection'

export interface ICurrentBehavior<V extends object> {
  values: V
  /** The names of the optional tools that are on. */
  tools?: string[]
  metadata?: Record<string, string>
  id?: string
  version?: number
  isTest?: boolean
}

/**
 * The behavior that the call being answered must have: what a user wrote, as
 * it was when the call started. Inject it in the mindset.
 *
 * ```typescript
 * constructor(private behavior: CurrentBehavior<ReceptionBehavior>) {}
 *
 * async describe() {
 *   const { name, knowledge } = await this.behavior.values()
 * ```
 */
@injectable()
export class CurrentBehavior<V extends object = Record<string, any>> {
  private current: ICurrentBehavior<V> | undefined

  /** One made by hand, to give it to a mindset in a unit test. */
  static of<V extends object>(given: ICurrentBehavior<V>): CurrentBehavior<V> {
    const behavior = new CurrentBehavior<V>()
    behavior.current = given
    return behavior
  }

  get id(): string | undefined {
    return this.current?.id
  }

  get version(): number | undefined {
    return this.current?.version
  }

  /**
   * It is being tried: by its tests, or by somebody who talks to a draft. No real
   * tool runs, and what the controller stores of a call may not be wanted.
   */
  get isTest(): boolean {
    return this.current?.isTest === true
  }

  /** What the user wrote and chose, with the class of `@mindset({ behavior })`. */
  async values(): Promise<V> {
    return this.require().values
  }

  /** The app's links to its own data: a team, the key that pays. They have no versions. */
  async metadata(): Promise<Record<string, string>> {
    return this.require().metadata ?? {}
  }

  /** @internal */
  enabledTools(): string[] {
    return this.require().tools ?? []
  }

  /** @internal The same one while nothing of it changes. */
  cacheKey(): string {
    const { id, version, metadata, values, tools } = this.require()
    return JSON.stringify(id ? [id, version, metadata] : [values, tools, metadata])
  }

  private require(): ICurrentBehavior<V> {
    if (this.current) return this.current
    throw new Error(
      'Nobody said which behavior this is: it comes with the calls of a channel ' +
        'connected with a behaviorId (ConnectedChannels.connect)',
    )
  }
}
