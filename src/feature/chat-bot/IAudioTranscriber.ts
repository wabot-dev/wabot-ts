import { Secret } from '@/core/secrets'

export interface IAudioTranscribeReq {
  model: string
  audio: Buffer
  mimeType?: string
  filename?: string
  provider?: string
  /** The key of a user (`ProviderKeys`) to use, as in `models()`. */
  keyId?: string
  /** The key of a user to use instead of the app's, for this request only. */
  apiKey?: Secret
}

export interface IAudioTranscribeRes {
  text: string
}

export interface IAudioTranscriber {
  /**
   * It uses the `apiKey` of each request when there is one. Without it, the
   * adapter is not used with the keys of users.
   */
  readonly acceptsApiKey?: boolean
  transcribe(req: IAudioTranscribeReq): Promise<IAudioTranscribeRes>
}
