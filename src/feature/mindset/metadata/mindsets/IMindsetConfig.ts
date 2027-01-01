import { type IConstructor } from '@/core/generics'
import type { IMindset } from '../../IMindset'
// Type-only import: keeps this a compile-time reference so there is no runtime
// module cycle between the mindset and agent features.
import type { IBehaviorConfig } from '@/feature/behavior'
import type { IProviderKeyKind } from '@/feature/provider-key'
import type { IMindsetAgentBinding } from '@/feature/agent/MindsetAgentToolset'

export interface IMindsetConfig {
  /** `@tools` classes the mindset can call directly. */
  tools?: IConstructor<any>[]
  /**
   * `@tools` classes whose functions are off until {@link IMindset.enabledTools}
   * names them: what each user may turn on in their own assistant. List them for
   * a form with the injectable `ToolCatalog`.
   */
  optionalTools?: IConstructor<any>[]
  /**
   * @deprecated Use {@link IMindsetConfig.tools} instead. Kept as an alias for
   * backwards compatibility; when both are set they are merged.
   */
  modules?: IConstructor<any>[]
  /**
   * Agents the mindset can call autonomously. Each becomes a callable tool in the
   * mindset's schema; invoking it runs a fresh, isolated agent session and feeds
   * the agent's reply back into the chat loop. Use the object binding form to
   * gate which of the agent's tools are reachable (`allow`/`deny`).
   */
  agents?: IMindsetAgentBinding[]
  /**
   * Agents that are off until {@link IMindset.enabledTools} names them, by the
   * name of their tool: the binding's `name`, or `ask_<agent_slug>`.
   */
  optionalAgents?: IMindsetAgentBinding[]
  /**
   * The providers whose keys users can bring, with `ProviderKeys`: `openaiKey()`,
   * `anthropicKey()`. `models()` says which key each model uses, with `keyId`.
   */
  userKeys?: IProviderKeyKind[]
  /**
   * What users may change of how it answers its calls, and the tests that each
   * change must pass, with `Behaviors`. The mindset reads it with
   * `CurrentBehavior`. It says which `optionalTools` are on, so there is no
   * `enabledTools()`.
   */
  behavior?: IBehaviorConfig
  /**
   * Cache the mindset's `describe()` + `models()` so they are computed **once per
   * mindset class** and reused across every chat and message, instead of on every
   * model round-trip. Opt-in — only enable it when the persona is static (does
   * NOT read per-chat state such as `ChatOperator`), or when the mindset says
   * which persona it is with {@link IMindset.cacheKey}.
   *
   * - `true` — cached for the process lifetime (until restart or manual invalidation).
   * - `{ revalidate: N }` — cached, then recomputed on the next use after N seconds.
   *
   * Invalidate on demand with the injectable `MindsetCache`.
   */
  cache?: boolean | IMindsetCacheConfig
}

export interface IMindsetCacheConfig {
  /** Seconds before a cached description is recomputed on next use. Omit = never expire. */
  revalidate?: number
}

/** Normalize `@mindset({ cache })` into `undefined` (no cache) or a config object. */
export function normalizeMindsetCache(
  cache: IMindsetConfig['cache'],
): IMindsetCacheConfig | undefined {
  if (!cache) return undefined
  return cache === true ? {} : cache
}

/**
 * The `@tools` classes a mindset exposes: the preferred `tools` plus the
 * deprecated `modules` alias, merged and de-duplicated (same class listed in
 * both counts once).
 */
export function mindsetToolClasses(config?: IMindsetConfig): IConstructor<any>[] {
  return [...new Set([...(config?.tools ?? []), ...(config?.modules ?? [])])]
}
