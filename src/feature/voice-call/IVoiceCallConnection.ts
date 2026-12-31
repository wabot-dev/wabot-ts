export type VoiceCallDirection = 'inbound' | 'outbound'

/** Identity/metadata of a single voice call. */
export interface IVoiceCallConnection {
  /** Provider-side call id (e.g. Twilio CallSid). */
  callId: string
  /** Caller number in E.164 (e.g. +57...), or the `caller` of a web call's link. */
  from: string
  /** Callee number in E.164. Empty in a web call. */
  to: string
  direction: VoiceCallDirection
  channelName: string
  /** The connected channel it came by (`@connectable`), or the one tried from a page, if any. */
  channelId?: string
  /**
   * What the app put in the connected channel, and in the link of a web call
   * (`WebVoiceCalls.create`).
   */
  metadata?: Record<string, string>
}
