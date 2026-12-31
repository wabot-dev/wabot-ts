export type VoiceAudioFormat = 'g711_ulaw' | 'pcm16'

/** `far_field`: the microphone of a laptop or a room. `near_field`: the one of a headset. */
export type VoiceNoiseReduction = 'near_field' | 'far_field'

/**
 * A full-duplex audio stream to the caller, implemented per telephony provider
 * (Twilio, etc.). Audio frames are base64-encoded in {@link VoiceAudioFormat}.
 *
 * Listener registration is additive: each `on*` call adds a listener.
 */
export interface IVoiceMediaStream {
  readonly format: VoiceAudioFormat
  /**
   * What the model should clean from what the caller's microphone hears, before
   * it decides that somebody speaks. Without it, nothing.
   */
  readonly noiseReduction?: VoiceNoiseReduction

  /** Inbound caller audio (base64 frames in `format`). */
  onAudio(listener: (audioBase64: string) => void): void
  /** Caller keypad (DTMF) digits, when the provider surfaces them. */
  onDtmf(listener: (digit: string) => void): void
  /**
   * The call/stream ended (caller hung up or transport closed). Called at once
   * if it already did: the caller may hang up while the engine is connecting.
   */
  onClose(listener: () => void): void

  /** Play audio to the caller (base64 frame in `format`). */
  play(audioBase64: string): void
  /**
   * The caller interrupted: drop the audio not heard yet. Where it can be, the
   * bot ends the word it was saying instead of being cut in the middle.
   */
  clear(): void
  /**
   * Lower the voice of the bot, or bring it back: a sound was heard, and it is
   * not known yet if it is the caller. After `clear()` it is back. Optional:
   * without it, it sounds the same.
   */
  duck?(on: boolean): void
  /**
   * End the call. `reason` reaches the caller's side where there is one to read
   * it (a web page): `bot-ended`, `failed`, `time-limit`, `shutdown` or your own.
   */
  hangup(reason?: string): void

  /**
   * Resolve once the provider confirms all queued outbound audio has finished
   * playing (or `timeoutMs` elapses / the stream closes). Optional: providers
   * without playback confirmation can omit it, and callers should treat a
   * missing implementation as "nothing to wait for". Used to let the bot's
   * final words finish before hanging up.
   */
  waitForDrain?(timeoutMs?: number): Promise<void>
}
