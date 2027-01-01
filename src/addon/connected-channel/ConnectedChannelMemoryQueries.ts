import {
  ConnectedChannel,
  ConnectedChannelRepository,
  IConnectedChannelCount,
  IConnectedChannelQueries,
} from '@/feature/connected-channel'
import { memExtension, MemoryRepositoryExtension } from '@/feature/repository'

/** In-memory queries of {@link ConnectedChannelRepository}. Registers itself on import. */
@memExtension(ConnectedChannelRepository)
export class ConnectedChannelMemoryQueries
  extends MemoryRepositoryExtension<ConnectedChannel>
  implements IConnectedChannelQueries
{
  async findByMetadata(metadata: Record<string, string>): Promise<ConnectedChannel[]> {
    return [...this.items.values()]
      .filter((item) => Object.entries(metadata).every(([k, v]) => item.metadata[k] === v))
      .map((item) => this.clone(item))
  }

  async countByOrigin(): Promise<IConnectedChannelCount[]> {
    const counts = new Map<string, IConnectedChannelCount>()
    for (const { to, kind, receivesAt = null } of this.items.values()) {
      const key = JSON.stringify([to, kind, receivesAt])
      const group = counts.get(key) ?? { to, kind, receivesAt, count: 0 }
      group.count++
      counts.set(key, group)
    }
    return [...counts.values()]
  }
}
