import { ProviderKey } from './ProviderKey'

/** The queries of {@link ProviderKeyRepository} written once per adapter. */
export interface IProviderKeyQueries {
  /** Keys whose metadata contains every given key/value pair. */
  findByMetadata(metadata: Record<string, string>): Promise<ProviderKey[]>
}
