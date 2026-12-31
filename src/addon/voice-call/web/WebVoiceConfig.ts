import { injectable } from '@/core/injection'

export const DEFAULT_WEB_VOICE_PATH = '/voice/web'

export interface IWebVoiceConfigOptions {
  path?: string
  voice?: string
}

/** Configuration of a web voice channel. Each `@webVoice` builds its own. */
@injectable()
export class WebVoiceConfig {
  readonly path: string
  readonly voice?: string

  constructor(options: IWebVoiceConfigOptions = {}) {
    this.path = options.path ?? DEFAULT_WEB_VOICE_PATH
    this.voice = options.voice
    if (!/^(\/[\w.-]+)+$/.test(this.path)) {
      throw new Error(`@webVoice path must be like /voice/web (got '${this.path}')`)
    }
  }
}
