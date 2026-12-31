import { PgJsonbRepositoryExtension } from '@/feature/pg'
import { dbExtension } from '@/feature/repository'
import { CallRecording, CallRecordingRepository, ICallRecordingQueries } from '@/feature/voice-call'

/** Postgres queries of {@link CallRecordingRepository}. Registers itself on import. */
@dbExtension(CallRecordingRepository)
export class CallRecordingPgQueries
  extends PgJsonbRepositoryExtension<CallRecording>
  implements ICallRecordingQueries
{
  search: ICallRecordingQueries['search'] = ({ metadata, channelId, before, limit, now }) => {
    const sql = `
      SELECT ${this.columns}
        FROM ${this.table}
       WHERE data @> $1::jsonb
         AND ($2::timestamp IS NULL OR created_at < $2)
         AND (data->>'expiresAt' IS NULL OR (data->>'expiresAt')::bigint > $3)
       ORDER BY created_at DESC
       LIMIT $4
    `
    const like = JSON.stringify({ ...(metadata && { metadata }), channelId })
    return this.query(sql, [like, before ?? null, now.getTime(), limit])
  }

  findExpired: ICallRecordingQueries['findExpired'] = (now, limit) => {
    const sql = `
      SELECT ${this.columns}
        FROM ${this.table}
       WHERE (data->>'expiresAt')::bigint <= $1
       LIMIT $2
    `
    return this.query(sql, [now.getTime(), limit])
  }
}
