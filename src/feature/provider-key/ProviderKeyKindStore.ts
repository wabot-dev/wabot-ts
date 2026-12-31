import { singleton } from '@/core/injection'
import { type IProviderKeyKind } from './IProviderKeyKind'

/**
 * The `userKeys` of each `@mindset` and `@agent`.
 *
 * @internal
 */
@singleton()
export class ProviderKeyKindStore {
  private kinds = new Map<Function, IProviderKeyKind[]>()

  save(target: Function, kinds: IProviderKeyKind[]): void {
    const providers = kinds.map(({ provider }) => provider)
    const repeated = providers.find((provider, index) => providers.indexOf(provider) !== index)
    if (repeated) throw new Error(`${target.name}: '${repeated}' is twice in userKeys`)
    this.kinds.set(target, kinds)
  }

  get(target: Function): IProviderKeyKind[] | undefined {
    return this.kinds.get(target)
  }

  /** Whether users can bring keys, of this provider or of any. */
  offers(provider?: string): boolean {
    for (const kinds of this.kinds.values()) {
      if (kinds.some((kind) => provider === undefined || kind.provider === provider)) return true
    }
    return false
  }
}
