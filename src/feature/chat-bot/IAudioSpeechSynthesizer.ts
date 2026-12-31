import { Secret } from '@/core/secrets'
import type { VoiceAudioFormat } from '@/feature/voice-call'

export type AudioResponseFormat = 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm'

export interface IAudioSynthesizeReq {
  model: string
  /** Without it, the adapter's own, if it has one. */
  voice?: string
  text: string
  format?: AudioResponseFormat
  speed?: number
  provider?: string
  /** The key of a user (`ProviderKeys`) to use, as in `models()`. */
  keyId?: string
  /** The key of a user to use instead of the app's, for this request only. */
  apiKey?: Secret
}

export interface IAudioSynthesizeRes {
  audio: Buffer
  format: AudioResponseFormat
  mimeType: string
}

/** A sentence of a call, to say as soon as possible. */
export interface ISpeechStreamReq {
  model: string
  voice: string
  text: string
  /** The sentence before it, so the voice goes on instead of starting over. */
  previousText?: string
  /** What the call takes: `g711_ulaw` is at 8 kHz, and `pcm16` at 24 kHz. */
  audioFormat: VoiceAudioFormat
  /** The key of a user to use instead of the app's, for this request only. */
  apiKey?: Secret
  /** Aborted when nobody will hear the rest: the caller interrupted. */
  signal?: AbortSignal
}

/** A voice to choose. */
export interface IVoiceOption {
  /** What goes in `voice`. */
  voice: string
  name: string
  description?: string
  languages?: string[]
  /** An audio of the provider with a sample. */
  previewUrl?: string
}

export interface IAudioSpeechSynthesizer {
  /**
   * It uses the `apiKey` of each request when there is one. Without it, the
   * adapter is not used with the keys of users.
   */
  readonly acceptsApiKey?: boolean
  synthesize(req: IAudioSynthesizeReq): Promise<IAudioSynthesizeRes>
  /** Say a sentence, giving the audio as it is generated. Without it, it has no voice in calls. */
  stream?(req: ISpeechStreamReq): AsyncIterable<Buffer>
  /** The voices of an account, for {@link Voices}. */
  voices?(req: { apiKey?: Secret }): Promise<IVoiceOption[]>
}
