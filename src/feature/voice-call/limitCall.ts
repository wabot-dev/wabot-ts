import { IVoiceMediaStream } from './IVoiceMediaStream'

/** The most that a timer waits: with more it would ring at once. */
const MAX_TIMER_MS = 2 ** 31 - 1

/**
 * Hang up a call, as `time-limit`, if it lasts so many seconds.
 *
 * @internal
 */
export function limitCall(media: IVoiceMediaStream, maxSeconds: number): void {
  const ms = Math.min(maxSeconds * 1000, MAX_TIMER_MS)
  const limit = setTimeout(() => media.hangup('time-limit'), ms)
  media.onClose(() => clearTimeout(limit))
}
