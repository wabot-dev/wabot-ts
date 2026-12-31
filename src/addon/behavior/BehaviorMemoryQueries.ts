import { Behavior, BehaviorRepository, IBehaviorQueries } from '@/feature/behavior'
import { memExtension, MemoryRepositoryExtension } from '@/feature/repository'

/** In-memory queries of {@link BehaviorRepository}. Registers itself on import. */
@memExtension(BehaviorRepository)
export class BehaviorMemoryQueries
  extends MemoryRepositoryExtension<Behavior>
  implements IBehaviorQueries
{
  async findByMetadata(metadata: Record<string, string>): Promise<Behavior[]> {
    if (Object.values(metadata).includes(undefined!)) return []
    return [...this.items.values()]
      .filter((item) => Object.entries(metadata).every(([k, v]) => item.metadata[k] === v))
      .map((item) => this.clone(item))
  }
}
