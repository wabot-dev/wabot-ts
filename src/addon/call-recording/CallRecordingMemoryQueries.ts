import { memExtension, MemoryRepositoryExtension } from '@/feature/repository'
import { CallRecording, CallRecordingRepository, ICallRecordingQueries } from '@/feature/voice-call'

/** In-memory queries of {@link CallRecordingRepository}. Registers itself on import. */
@memExtension(CallRecordingRepository)
export class CallRecordingMemoryQueries
  extends MemoryRepositoryExtension<CallRecording>
  implements ICallRecordingQueries
{
  search: ICallRecordingQueries['search'] = async ({ metadata, channelId, before, limit, now }) =>
    [...this.items.values()]
      .filter((item) => !(item.expiresAt && item.expiresAt <= now))
      .filter((item) => !before || item.createdAt < before)
      .filter((item) => channelId === undefined || item.channelId === channelId)
      .filter((item) =>
        Object.entries(metadata ?? {}).every(([name, value]) => item.metadata[name] === value),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((item) => this.clone(item))

  findExpired: ICallRecordingQueries['findExpired'] = async (now, limit) =>
    [...this.items.values()]
      .filter((item) => item.expiresAt && item.expiresAt <= now)
      .slice(0, limit)
      .map((item) => this.clone(item))
}
