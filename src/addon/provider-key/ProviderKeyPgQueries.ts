import { PgJsonbRepositoryExtension } from '@/feature/pg'
import { IProviderKeyQueries, ProviderKey, ProviderKeyRepository } from '@/feature/provider-key'
import { dbExtension } from '@/feature/repository'

/** Postgres queries of {@link ProviderKeyRepository}. Registers itself on import. */
@dbExtension(ProviderKeyRepository)
export class ProviderKeyPgQueries
  extends PgJsonbRepositoryExtension<ProviderKey>
  implements IProviderKeyQueries
{
  async findByMetadata(metadata: Record<string, string>): Promise<ProviderKey[]> {
    // JSON drops it, and the filter would match everybody's.
    if (Object.values(metadata).includes(undefined!)) return []
    const sql = `
      SELECT ${this.columns}
        FROM ${this.table}
       WHERE data @> $1::jsonb
    `
    return this.query(sql, [JSON.stringify({ metadata })])
  }
}
