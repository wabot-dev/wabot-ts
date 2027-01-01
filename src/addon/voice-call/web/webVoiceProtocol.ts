/**
 * What the page and the app say to each other in a web call. Audio goes as
 * binary messages, both ways: 16-bit little-endian PCM, mono, at 24 kHz (what
 * realtime models speak). Everything else is a JSON text message.
 *
 * @internal
 */
export const WEB_VOICE_SAMPLE_RATE = 24_000
export const WEB_VOICE_BYTES_PER_SECOND = WEB_VOICE_SAMPLE_RATE * 2

/** From the app to the page. */
export type IWebVoiceServerMessage =
  /** The link was good: the call begins. */
  | { type: 'ready' }
  /** The caller interrupted: end the word, and drop the audio after it. */
  | { type: 'clear' }
  /** Lower the voice of the bot, or bring it back. */
  | { type: 'duck'; on: boolean }
  /** Say `drained` when everything sent until here has been heard. */
  | { type: 'drain'; id: number }

/** From the page to the app. */
export type IWebVoiceClientMessage = { type: 'drained'; id: number }

/** WebSocket close code for a link that does not work; the reason is a {@link WebVoiceRefusal}. */
export const WEB_VOICE_REFUSED = 4401
export type WebVoiceRefusal = 'LINK_INVALID' | 'LINK_EXPIRED' | 'LINK_USED'

/** Where the page gets the audio processor, from the path of the calls. */
export const WEB_VOICE_WORKLET = 'worklet.js'
export const WEB_VOICE_PROCESSOR = 'wabot-voice-call'
/** The query parameter of the link with the sealed call. */
export const WEB_VOICE_LINK_PARAMETER = 'call'
