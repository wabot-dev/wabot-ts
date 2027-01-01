import { CrudRepository } from '@/core/repository'
import { queryExtension, repository } from '@/feature/repository'
import { IProviderKeyQueries } from './IProviderKeyQueries'
import { ProviderKey } from './ProviderKey'

/**
 * The keys that users brought. Read them here; to connect, replace or remove
 * one use `ProviderKeys`.
 */
@repository({ schema: 'wabot', table: 'provider_key', constructor: ProviderKey })
export class ProviderKeyRepository extends CrudRepository<ProviderKey, IProviderKeyQueries> {
  @queryExtension() declare findByMetadata: (
    metadata: Record<string, string>,
  ) => Promise<ProviderKey[]>
}
