import { Secret } from '@/core/secrets'

export type AudioResponseFormat = 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm'

export interface IAudioSynthesizeReq {
  model: string
  voice: string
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

export interface IAudioSpeechSynthesizer {
  /**
   * It uses the `apiKey` of each request when there is one. Without it, the
   * adapter is not used with the keys of users.
   */
  readonly acceptsApiKey?: boolean
  synthesize(req: IAudioSynthesizeReq): Promise<IAudioSynthesizeRes>
}
