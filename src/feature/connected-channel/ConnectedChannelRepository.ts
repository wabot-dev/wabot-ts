import { CrudRepository } from '@/core/repository'
import { query, queryExtension, repository } from '@/feature/repository'
import { ConnectedChannel } from './ConnectedChannel'
import { IConnectedChannelCount, IConnectedChannelQueries } from './IConnectedChannelQueries'

/**
 * The channels that users connected. Read them here; to connect, change or
 * remove one use `ConnectedChannels`, which also tells the provider.
 */
@repository({ schema: 'wabot', table: 'connected_channel', constructor: ConnectedChannel })
export class ConnectedChannelRepository extends CrudRepository<
  ConnectedChannel,
  IConnectedChannelQueries
> {
  @query() declare findOneByKey: (key: string) => Promise<ConnectedChannel | null>

  @query() declare findOneByKindAndExternalId: (
    kind: string,
    externalId: string,
  ) => Promise<ConnectedChannel | null>

  @query() declare findByKindAndExternalIdIn: (
    kind: string,
    externalIds: string[],
  ) => Promise<ConnectedChannel[]>

  @query() declare findByReceivesAt: (receivesAt: string) => Promise<ConnectedChannel[]>

  @queryExtension() declare findByMetadata: (
    metadata: Record<string, string>,
  ) => Promise<ConnectedChannel[]>

  @queryExtension() declare countByOrigin: () => Promise<IConnectedChannelCount[]>
}
