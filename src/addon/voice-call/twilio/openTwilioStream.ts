import { IVoiceSocket } from '@/feature/voice-call'
import { ITwilioStreamStart, TwilioVoiceMediaStream } from './TwilioVoiceMediaStream'

/** Twilio sends some 20 ms of audio in each message. @internal */
export const MAX_TWILIO_MESSAGE = 64 * 1024
/** How long a stream may stay without saying which call it is. */
const START_TIMEOUT_MS = 10_000

/**
 * The media stream of a call, once Twilio says which one it is. Rejects if it
 * never does. `hangup` ends the call, by closing the socket if it is not given.
 *
 * @internal
 */
export function openTwilioStream(
  socket: IVoiceSocket,
  hangup: (start: ITwilioStreamStart, reason?: string) => void = () => socket.close(),
): Promise<{ start: ITwilioStreamStart; media: TwilioVoiceMediaStream }> {
  return new Promise((resolve, reject) => {
    let started: ITwilioStreamStart | undefined
    const media = new TwilioVoiceMediaStream({
      send: (data) => socket.send(data),
      close: (reason) => (started ? hangup(started, reason) : socket.close()),
    })
    const failed = (why: string) => reject(new Error(`The media stream of Twilio ${why}`))
    const timer = setTimeout(() => failed('did not say which call it is'), START_TIMEOUT_MS)
    timer.unref?.()

    media.onStart((start) => {
      if (started) return // one stream is one call
      started = start
      clearTimeout(timer)
      resolve({ start, media })
    })
    socket.onClose(() => {
      clearTimeout(timer)
      media.handleClose()
      failed('closed before it started')
    })
    socket.onMessage((data) => media.handleMessage(data.toString()))
  })
}
