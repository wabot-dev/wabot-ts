import { CallRecording } from './CallRecording'

export interface ICallRecordingSearch {
  /** The ones whose metadata contains every given key/value pair. */
  metadata?: Record<string, string>
  /** The ones of a connected channel. */
  channelId?: string
  /** The ones of calls that started before: the `createdAt` of the last one you have. */
  before?: Date
  /** Default 50. */
  limit?: number
}

/** The queries of {@link CallRecordingRepository} written once per adapter. */
export interface ICallRecordingQueries {
  /** Newest first, without the expired ones. */
  search(asked: ICallRecordingSearch & { limit: number; now: Date }): Promise<CallRecording[]>
  findExpired(now: Date, limit: number): Promise<CallRecording[]>
}
