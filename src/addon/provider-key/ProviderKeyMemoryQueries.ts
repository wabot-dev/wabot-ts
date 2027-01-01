import { IProviderKeyQueries, ProviderKey, ProviderKeyRepository } from '@/feature/provider-key'
import { memExtension, MemoryRepositoryExtension } from '@/feature/repository'

/** In-memory queries of {@link ProviderKeyRepository}. Registers itself on import. */
@memExtension(ProviderKeyRepository)
export class ProviderKeyMemoryQueries
  extends MemoryRepositoryExtension<ProviderKey>
  implements IProviderKeyQueries
{
  async findByMetadata(metadata: Record<string, string>): Promise<ProviderKey[]> {
    return [...this.items.values()]
      .filter((item) => Object.entries(metadata).every(([k, v]) => item.metadata[k] === v))
      .map((item) => this.clone(item))
  }
}
