import { Behavior } from './Behavior'

/** The queries of `BehaviorRepository` written once per adapter. */
export interface IBehaviorQueries {
  /** The ones whose metadata contains every given key/value pair. */
  findByMetadata(metadata: Record<string, string>): Promise<Behavior[]>
}
