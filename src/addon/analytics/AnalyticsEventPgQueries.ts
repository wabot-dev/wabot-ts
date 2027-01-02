import {
  AnalyticsEvent,
  AnalyticsEventRepository,
  DayPart,
  emptyDay,
  IAnalyticsEventFilter,
  IAnalyticsEventQueries,
  IDayTotals,
} from '@/feature/analytics'
import { PgJsonbRepositoryExtension, withPgClient } from '@/feature/pg'
import { dbExtension } from '@/feature/repository'

/** Postgres takes up to 65,535 values in one statement. */
const ROWS_AT_ONCE = 500

/** Postgres queries of {@link AnalyticsEventRepository}. Registers itself on import. */
@dbExtension(AnalyticsEventRepository)
export class AnalyticsEventPgQueries
  extends PgJsonbRepositoryExtension<AnalyticsEvent>
  implements IAnalyticsEventQueries
{
  insertMany: IAnalyticsEventQueries['insertMany'] = async (events) => {
    for (let i = 0; i < events.length; i += ROWS_AT_ONCE) {
      const rows = events.slice(i, i + ROWS_AT_ONCE).map((event) => this.values(event))
      const width = this.columnsList.length
      const places = rows
        .map((row, r) => `(${row.map((_, c) => `$${r * width + c + 1}`).join(', ')})`)
        .join(', ')
      await this.exec(
        `INSERT INTO ${this.table} (${this.columns}) VALUES ${places} ON CONFLICT (id) DO NOTHING`,
        rows.flat(),
      )
    }
  }

  recentVisits: IAnalyticsEventQueries['recentVisits'] = async (who, since, limit) => {
    const [condition, value] =
      'userId' in who
        ? [`data->>'userId' = $1`, who.userId]
        : 'visit' in who
          ? ['visit = $1', who.visit]
          : ['visitor = $1', who.visitor]
    const rows = await this.rows<{ data: any; seen: string }>(
      `SELECT v.data, s.seen
         FROM (SELECT visit, max(at) AS seen
                 FROM ${this.table}
                WHERE ${condition} AND at > $2 AND visit <> ''
                GROUP BY visit
                ORDER BY seen DESC
                LIMIT $3) s
         JOIN ${this.table} v ON v.id = s.visit
        ORDER BY s.seen DESC`,
      [value, since, limit],
    )
    return rows.map(({ data, seen }) => ({ visit: new AnalyticsEvent(data), seenAt: Number(seen) }))
  }

  findRedirect: IAnalyticsEventQueries['findRedirect'] = async (visitor, path, since) => {
    const found = await this.query(
      `SELECT ${this.columns}
         FROM ${this.table}
        WHERE visitor = $1 AND at > $2 AND kind = 'redirect' AND data->>'path' = $3
        ORDER BY at DESC
        LIMIT 1`,
      [visitor, since, path],
    )
    return found[0] ?? null
  }

  moveVisit: IAnalyticsEventQueries['moveVisit'] = (visit, visitor, probable) => {
    const moved = `data || jsonb_build_object('visitor', $2::text)`
    const unsure = `jsonb_set(jsonb_set(${moved}, '{origin,certainty}', '"probable"', false), '{first,certainty}', '"probable"', false)`
    return this.exec(
      `UPDATE ${this.table} SET visitor = $2, data = ${probable ? unsure : moved} WHERE visit = $1`,
      [visit, visitor],
    )
  }

  async totals(filter: IAnalyticsEventFilter): Promise<IDayTotals[]> {
    const values = [filter.from, filter.to, ...(filter.like ? [JSON.stringify(filter.like)] : [])]
    const inDays = 'day BETWEEN $1 AND $2'
    const done = (kind: string) =>
      `FROM ${this.table} WHERE ${inDays} AND kind = '${kind}'${filter.like ? ' AND data @> $3::jsonb' : ''}`
    // A visit is the one of whoever did, at any moment of it, what is asked for.
    const visits = `FROM ${this.table} WHERE ${inDays} AND kind = 'visit'${
      filter.like
        ? ` AND visit IN (SELECT visit FROM ${this.table} WHERE ${inDays} AND data @> $3::jsonb)`
        : ''
    }`
    const count = 'count(*)::int'
    const visitors = 'count(DISTINCT visitor)::int AS visitors'
    const origin = (name: string) => `data->'origin'->>'${name}'`

    const days = new Map<string, IDayTotals>()
    const dayOf = (row: { day: string }) => {
      let day = days.get(row.day)
      if (!day) days.set(row.day, (day = emptyDay(row.day)))
      return day
    }
    type Row = { day: string } & Record<string, any>
    const ask = async (part: DayPart, sql: string): Promise<Row[]> =>
      !filter.parts || filter.parts.includes(part) ? this.rows<Row>(sql, values) : []

    for (const row of await ask(
      'visits',
      `SELECT day, ${count} AS visits, ${visitors} ${visits} GROUP BY day`,
    )) {
      Object.assign(dayOf(row), { visits: row.visits, visitors: row.visitors })
    }
    for (const row of await ask(
      'views',
      `SELECT day, ${count} AS views ${done('page')} GROUP BY day`,
    )) {
      dayOf(row).views = row.views
    }
    for (const { day, ...page } of await ask(
      'pages',
      `SELECT day, data->>'path' AS path, ${count} AS views,
              count(DISTINCT visit)::int AS visits, ${visitors}
         ${done('page')} GROUP BY 1, 2`,
    )) {
      dayOf({ day }).pages.push(page as any)
    }
    for (const { day, ...audience } of await ask(
      'audience',
      `SELECT day, data->>'country' AS country, data->>'device' AS device, ${count} AS visits, ${visitors}
         ${visits} GROUP BY 1, 2, 3`,
    )) {
      dayOf({ day }).audience.push(withoutNulls(audience))
    }
    for (const { day, ...from } of await ask(
      'origins',
      `SELECT day, ${origin('channel')} AS channel, ${origin('source')} AS source,
              ${origin('campaign')} AS campaign, ${origin('campaignId')} AS "campaignId",
              (${origin('maybeAd')})::boolean AS "maybeAd", ${origin('certainty')} AS certainty,
              ${count} AS visits, ${visitors}
         ${visits} GROUP BY 1, 2, 3, 4, 5, 6, 7`,
    )) {
      dayOf({ day }).origins.push(withoutNulls(from))
    }
    for (const [kind, list] of [
      ['click', 'clicks'],
      ['action', 'actions'],
    ] as const) {
      for (const { day, ...times } of await ask(
        list,
        `SELECT day, data->>'name' AS name, max(data->>'text') AS text, data->>'path' AS path, ${count} AS times
           ${done(kind)} GROUP BY 1, 2, 4`,
      )) {
        dayOf({ day })[list].push(withoutNulls(times))
      }
    }
    return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1))
  }

  daysBefore: IAnalyticsEventQueries['daysBefore'] = async (day) => {
    const rows = await this.rows<{ day: string }>(
      `SELECT DISTINCT day FROM ${this.table} WHERE day < $1 ORDER BY day`,
      [day],
    )
    return rows.map((row) => row.day)
  }

  deleteDay: IAnalyticsEventQueries['deleteDay'] = (day) =>
    this.exec(`DELETE FROM ${this.table} WHERE day = $1`, [day])

  findOfUser: IAnalyticsEventQueries['findOfUser'] = (userId, wholeVisits) =>
    this.query(
      `SELECT ${this.columns} FROM ${this.table} WHERE ${this.ofUser(wholeVisits)} ORDER BY at, created_at`,
      [userId],
    )

  deleteOfUser: IAnalyticsEventQueries['deleteOfUser'] = async (userId, wholeVisits) => {
    const rows = await this.rows(
      `DELETE FROM ${this.table} WHERE ${this.ofUser(wholeVisits)} RETURNING id`,
      [userId],
    )
    return rows.length
  }

  private ofUser(wholeVisits: boolean): string {
    const own = `data->>'userId' = $1`
    if (!wholeVisits) return own
    return `(${own} OR visit IN (SELECT visit FROM ${this.table} WHERE ${own} AND visit <> ''))`
  }

  /** Rows that are not entities. */
  private rows<R extends object>(sql: string, values: unknown[]): Promise<R[]> {
    return withPgClient(this.pool, async (client) => {
      await this.ensureTable(client)
      return (await client.query<R>(sql, values)).rows
    })
  }
}

function withoutNulls(row: Record<string, unknown>): any {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null))
}
