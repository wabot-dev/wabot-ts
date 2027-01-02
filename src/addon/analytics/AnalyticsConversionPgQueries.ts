import {
  AnalyticsConversion,
  AnalyticsConversionRepository,
  IAnalyticsConversionFilter,
  IAnalyticsConversionQueries,
  IConversionCount,
} from '@/feature/analytics'
import { PgJsonbRepositoryExtension, withPgClient } from '@/feature/pg'
import { dbExtension } from '@/feature/repository'

/** Postgres queries of {@link AnalyticsConversionRepository}. Registers itself on import. */
@dbExtension(AnalyticsConversionRepository)
export class AnalyticsConversionPgQueries
  extends PgJsonbRepositoryExtension<AnalyticsConversion>
  implements IAnalyticsConversionQueries
{
  search: IAnalyticsConversionQueries['search'] = (filter, { limit, before }) =>
    this.query(
      `SELECT ${this.columns}
         FROM ${this.table}
        WHERE ${FILTER} AND ($4::bigint IS NULL OR (data->>'at')::bigint < $4)
        ORDER BY (data->>'at')::bigint DESC
        LIMIT $5`,
      [...valuesOf(filter), before ?? null, limit],
    )

  countByCampaign: IAnalyticsConversionQueries['countByCampaign'] = async (filter) => {
    const origin = (name: string) => `data->'origin'->>'${name}'`
    const rows = await this.rows<Record<string, unknown>>(
      `SELECT data->>'name' AS name, ${origin('channel')} AS channel, ${origin('source')} AS source,
              ${origin('campaign')} AS campaign, ${origin('campaignId')} AS "campaignId",
              (${origin('maybeAd')})::boolean AS "maybeAd", ${origin('certainty')} AS certainty,
              count(*)::int AS times
         FROM ${this.table}
        WHERE ${FILTER}
        GROUP BY 1, 2, 3, 4, 5, 6, 7`,
      valuesOf(filter),
    )
    return rows.map(
      (row) =>
        Object.fromEntries(
          Object.entries(row).filter(([, value]) => value !== null),
        ) as unknown as IConversionCount,
    )
  }

  findOf: IAnalyticsConversionQueries['findOf'] = (who) => {
    const [condition, value] = ofWhom(who)
    const sql = `
      SELECT ${this.columns}
        FROM ${this.table}
       WHERE ${condition}
       ORDER BY (data->>'at')::bigint
    `
    return this.query(sql, [value])
  }

  /** Rows that are not entities. */
  private rows<R extends object>(sql: string, values: unknown[]): Promise<R[]> {
    return withPgClient(this.pool, async (client) => {
      await this.ensureTable(client)
      return (await client.query<R>(sql, values)).rows
    })
  }
}

const FILTER = `data->>'day' BETWEEN $1 AND $2 AND data @> $3::jsonb`

function valuesOf({ from, to, name, own }: IAnalyticsConversionFilter): unknown[] {
  return [from, to, JSON.stringify({ name, own })]
}

function ofWhom(who: { ref: string } | { userId: string }): [string, string] {
  return 'ref' in who ? [`data->>'ref' = $1`, who.ref] : [`data->>'userId' = $1`, who.userId]
}
