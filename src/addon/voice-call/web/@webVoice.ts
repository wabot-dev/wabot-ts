import type { ConfigReference } from '@/core/config'
import { resolveConfigReferences } from '@/core/config'
import type { IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import { VoiceControllerMetadataStore } from '@/feature/voice-call'
import { WebVoiceChannel } from './WebVoiceChannel'
import { WebVoiceConfig } from './WebVoiceConfig'

export interface IWebVoiceDecoratorConfig {
  /** Where the page connects. Default `/voice/web`. Give each channel its own. */
  path?: string | ConfigReference<string>
  /** Provider voice name. */
  voice?: string | ConfigReference<string>
}

/**
 * Routes calls made from a web page to a voice controller method, as
 * `@twilioVoice` does with phone calls. The page needs a link made by
 * {@link WebVoiceCalls}: without one nobody gets to the bot.
 */
export function webVoice(config: IWebVoiceDecoratorConfig = {}) {
  return function (target: object, propertyKey: string | symbol) {
    const resolved = resolveConfigReferences(config)
    container.resolve(VoiceControllerMetadataStore).saveVoiceChannelMetadata({
      channelConstructor: WebVoiceChannel,
      functionName: propertyKey.toString(),
      controllerConstructor: target.constructor as IConstructor<any>,
      channelConfig: new WebVoiceConfig({ path: resolved.path, voice: resolved.voice }),
    })
  }
}
