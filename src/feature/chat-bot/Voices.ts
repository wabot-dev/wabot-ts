import { singleton } from '@/core/injection'
import { IVoiceOption } from './IAudioSpeechSynthesizer'
import { UnionAudioSpeechSynthesizer } from './UnionAudioSpeechSynthesizer'

/** The voices that can be chosen, for a page where a person chooses one. */
@singleton()
export class Voices {
  constructor(private synthesizer: UnionAudioSpeechSynthesizer) {}

  /** Those of a provider: with `keyId`, of the account of that key; without it, of the app's. */
  list(of: { provider?: string; keyId?: string }): Promise<IVoiceOption[]> {
    return this.synthesizer.use(of, async (adapter, key) => {
      if (!adapter.voices) {
        throw new Error(
          `${adapter.constructor.name} cannot list its voices: offer the ones you choose`,
        )
      }
      return adapter.voices({ apiKey: key?.apiKey })
    })
  }
}
