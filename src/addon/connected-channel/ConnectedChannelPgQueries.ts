import {
  ConnectedChannel,
  ConnectedChannelRepository,
  IConnectedChannelCount,
  IConnectedChannelQueries,
} from '@/feature/connected-channel'
import { PgJsonbRepositoryExtension, withPgClient } from '@/feature/pg'
import { dbExtension } from '@/feature/repository'

/** Postgres queries of {@link ConnectedChannelRepository}. Registers itself on import. */
@dbExtension(ConnectedChannelRepository)
export class ConnectedChannelPgQueries
  extends PgJsonbRepositoryExtension<ConnectedChannel>
  implements IConnectedChannelQueries
{
  async findByMetadata(metadata: Record<string, string>): Promise<ConnectedChannel[]> {
    // JSON drops it, and the filter would match everybody's.
    if (Object.values(metadata).includes(undefined!)) return []
    const sql = `
      SELECT ${this.columns}
        FROM ${this.table}
       WHERE data @> $1::jsonb
    `
    return this.query(sql, [JSON.stringify({ metadata })])
  }

  async countByOrigin(): Promise<IConnectedChannelCount[]> {
    const sql = `
      SELECT data->>'to' AS "to",
             data->>'kind' AS "kind",
             data->>'receivesAt' AS "receivesAt",
             count(*)::int AS "count"
        FROM ${this.table}
       GROUP BY 1, 2, 3
    `
    return withPgClient(this.pool, async (client) => {
      await this.ensureTable(client)
      return (await client.query<IConnectedChannelCount>(sql)).rows
    })
  }
}
