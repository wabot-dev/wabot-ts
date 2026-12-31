import { injectable } from '@/core/injection'
import type { VoiceNoiseReduction } from '@/feature/voice-call'

export const DEFAULT_WEB_VOICE_PATH = '/voice/web'

export interface IWebVoiceConfigOptions {
  path?: string
  voice?: string
  noiseReduction?: VoiceNoiseReduction | false
}

/** Configuration of a web voice channel. Each `@webVoice` builds its own. */
@injectable()
export class WebVoiceConfig {
  readonly path: string
  readonly voice?: string
  readonly noiseReduction?: VoiceNoiseReduction

  constructor(options: IWebVoiceConfigOptions = {}) {
    this.path = options.path ?? DEFAULT_WEB_VOICE_PATH
    this.voice = options.voice
    // Most people talk to a laptop, whose microphone also hears its loudspeakers.
    this.noiseReduction = (options.noiseReduction ?? 'far_field') || undefined
    if (!/^(\/[\w.-]+)+$/.test(this.path)) {
      throw new Error(`@webVoice path must be like /voice/web (got '${this.path}')`)
    }
  }
}
