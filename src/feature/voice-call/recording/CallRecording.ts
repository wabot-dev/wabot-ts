import { Entity, IEntityData } from '@/core/entity'
import { VoiceCallDirection } from '../IVoiceCallConnection'

/**
 * - `recording`: the call goes on. If it stays so, the app died during the call:
 *   its audio is there up to that moment.
 * - `ready`: the call ended, and all of it is kept.
 * - `failed`: the audio could not be kept; there may be a part. The log says why.
 */
export type CallRecordingStatus = 'recording' | 'ready' | 'failed'

export interface ICallRecordingData extends IEntityData {
  callId: string
  channelName: string
  channelId?: string
  from: string
  to: string
  direction: VoiceCallDirection
  status: CallRecordingStatus
  seconds?: number
  expiresAt?: number
  metadata: Record<string, string>
}

/** The recording of a call. Read, play and delete it through `CallRecordings`. */
export class CallRecording extends Entity<ICallRecordingData> {
  /** The one of `CurrentCall`: link with it what the tools stored during the call. */
  get callId(): string {
    return this.data.callId
  }

  /** `webVoiceChannelName` when it was made from a page. */
  get channelName(): string {
    return this.data.channelName
  }

  /** The connected channel that was called, if any. */
  get channelId(): string | undefined {
    return this.data.channelId
  }

  get from(): string {
    return this.data.from
  }

  get to(): string {
    return this.data.to
  }

  get direction(): VoiceCallDirection {
    return this.data.direction
  }

  get status(): CallRecordingStatus {
    return this.data.status
  }

  /** How long it is. `undefined` until the call ends. */
  get seconds(): number | undefined {
    return this.data.seconds
  }

  /** When it is deleted (`keepDays`). `undefined` if it is kept until you delete it. */
  get expiresAt(): Date | undefined {
    return this.data.expiresAt === undefined ? undefined : new Date(this.data.expiresAt)
  }

  /** The app's links to its own data (a team): the ones of the channel, the link and `record`. */
  get metadata(): Record<string, string> {
    return this.data.metadata
  }

  /** @internal */
  finish(status: 'ready' | 'failed', seconds: number): void {
    Object.assign(this.data, { status, seconds })
  }
}
