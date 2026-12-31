import { ElevenLabsSpeechSynthesizer } from '@/addon/chat-bot/speech'
import { container } from '@/core/injection'
import { Secret } from '@/core/secrets'
import { IProviderKeyKind, keyProblem, ProviderKeyRejectedError } from '@/feature/provider-key'

export interface IElevenLabsKeyOptions {
  /**
   * The model that will speak (`eleven_flash_v2_5`): the key is accepted only if
   * it can say a word with it, which costs its owner a few characters. Without
   * it, only listing the voices is checked.
   */
  model?: string
}

/** ElevenLabs, for users to bring their own key with `userKeys`: the voice of calls and voice notes. */
export function elevenLabsKey({ model }: IElevenLabsKeyOptions = {}): IProviderKeyKind {
  return {
    provider: 'elevenlabs',
    title: 'ElevenLabs',
    async verify(apiKey: Secret) {
      const elevenLabs = container.resolve(ElevenLabsSpeechSynthesizer)
      try {
        const [first] = await elevenLabs.voices({ apiKey })
        if (!first) throw new ProviderKeyRejectedError('The account of the key has no voices')
        if (model) await elevenLabs.synthesize({ model, voice: first.voice, text: 'Ok.', apiKey })
      } catch (error) {
        const problem = keyProblem(error)
        throw problem ? new ProviderKeyRejectedError(problem, error) : error
      }
    },
  }
}
