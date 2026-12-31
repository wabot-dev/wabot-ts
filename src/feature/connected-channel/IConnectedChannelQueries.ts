import { ConnectedChannel } from './ConnectedChannel'

/** How many channels there are of a kind, by where they are connected and receive. */
export interface IConnectedChannelCount {
  to: string
  kind: string
  receivesAt: string | null
  count: number
}

/** The queries of {@link ConnectedChannelRepository} written once per adapter. */
export interface IConnectedChannelQueries {
  /** Channels whose metadata contains every given key/value pair. */
  findByMetadata(metadata: Record<string, string>): Promise<ConnectedChannel[]>
  countByOrigin(): Promise<IConnectedChannelCount[]>
}
