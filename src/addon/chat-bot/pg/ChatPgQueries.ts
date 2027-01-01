import { Chat, ChatRepository, IChatConnection, IChatQueries } from '@/feature/chat-bot'
import { PgJsonbRepositoryExtension } from '@/feature/pg'
import { dbExtension } from '@/feature/repository'

/**
 * Postgres implementation of {@link ChatRepository}'s custom queries. Ships
 * with the framework and registers itself on import. Uses JSONB containment
 * (`@>`) so a GIN index on `data` can serve the lookup.
 */
@dbExtension(ChatRepository)
export class ChatPgQueries extends PgJsonbRepositoryExtension<Chat> implements IChatQueries {
  findByConnection = async (connection: IChatConnection): Promise<Chat | null> => {
    // Containment ignores the keys the search leaves out, so a connection
    // without `channelId` would also find the chats of any channel that has one.
    const withoutChannelId = `
         AND EXISTS (
               SELECT 1
                 FROM jsonb_array_elements(data->'connections') AS connection
                WHERE connection @> ($1::jsonb->0)
                  AND NOT connection ? 'channelId'
             )
    `
    const sql = `
      SELECT ${this.columns}
        FROM ${this.table}
       WHERE data->'connections' @> $1::jsonb
       ${connection.channelId === undefined ? withoutChannelId : ''}
       LIMIT 1
    `
    const items = await this.query(sql, [JSON.stringify([connection])])
    return items.at(0) ?? null
  }
}
