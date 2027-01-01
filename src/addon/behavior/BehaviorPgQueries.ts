import { Behavior, BehaviorRepository, IBehaviorQueries } from '@/feature/behavior'
import { PgJsonbRepositoryExtension } from '@/feature/pg'
import { dbExtension } from '@/feature/repository'

/** Postgres queries of {@link BehaviorRepository}. Registers itself on import. */
@dbExtension(BehaviorRepository)
export class BehaviorPgQueries
  extends PgJsonbRepositoryExtension<Behavior>
  implements IBehaviorQueries
{
  async findByMetadata(metadata: Record<string, string>): Promise<Behavior[]> {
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
