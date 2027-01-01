import { singleton } from '@/core/injection'
import { IMindsetDescription, IMindsetModels } from './IMindset'

/** A mindset's loaded persona + models, with the time it was computed. */
export interface ILoadedMindset {
  description: IMindsetDescription
  models: IMindsetModels
  /** What `enabledTools()` returned, for a mindset with optional tools. */
  enabledTools?: string[]
  generatedAt: number
}

/** Personas kept per mindset class; past it, the oldest one is dropped. */
const MAX_KEYS_PER_CLASS = 1000

/**
 * Process-global cache of loaded mindsets, keyed by mindset class and, when the
 * mindset has one, by its `cacheKey()`. Used by
 * `MindsetOperator` when a mindset opts in via `@mindset({ cache })` so its
 * `describe()` + `models()` run once and are reused across chats/messages
 * instead of on every model round-trip.
 *
 * Inject it to invalidate on demand after the persona's inputs change:
 *
 * ```ts
 * constructor(private mindsets: MindsetCache) {}
 * this.mindsets.invalidate(EliaMindset) // next use recomputes
 * ```
 */
@singleton()
export class MindsetCache {
  private readonly entries = new Map<Function, Map<string, ILoadedMindset>>()

  get(mindsetClass: Function, key = ''): ILoadedMindset | undefined {
    return this.entries.get(mindsetClass)?.get(key)
  }

  set(mindsetClass: Function, loaded: ILoadedMindset, key = ''): void {
    let byKey = this.entries.get(mindsetClass)
    if (!byKey) this.entries.set(mindsetClass, (byKey = new Map()))
    byKey.delete(key) // set again at the end: the first entry is the oldest
    byKey.set(key, loaded)
    if (byKey.size > MAX_KEYS_PER_CLASS) byKey.delete(byKey.keys().next().value!)
  }

  /**
   * Drop what is cached for one mindset class, or only for one `cacheKey()` of
   * it; next use recomputes.
   */
  invalidate(mindsetClass: Function, key?: string): void {
    if (key === undefined) {
      this.entries.delete(mindsetClass)
      return
    }
    const byKey = this.entries.get(mindsetClass)
    byKey?.delete(key)
    if (byKey?.size === 0) this.entries.delete(mindsetClass)
  }

  /** Drop every cached mindset description. */
  invalidateAll(): void {
    this.entries.clear()
  }

  /** The mindset classes currently cached. */
  cachedClasses(): Function[] {
    return [...this.entries.keys()]
  }
}
