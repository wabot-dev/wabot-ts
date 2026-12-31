import { container, singleton } from '@/core/injection'
import { adapterForKey, ProviderKeyring } from '@/feature/provider-key/ProviderKeyring'
import { AudioAdapterRegistry } from './AudioAdapterRegistry'
import {
  IAudioSpeechSynthesizer,
  IAudioSynthesizeReq,
  IAudioSynthesizeRes,
} from './IAudioSpeechSynthesizer'

@singleton()
export class UnionAudioSpeechSynthesizer implements IAudioSpeechSynthesizer {
  constructor(private registry: AudioAdapterRegistry) {}

  async synthesize(req: IAudioSynthesizeReq): Promise<IAudioSynthesizeRes> {
    const { keyId } = req
    if (keyId) {
      return container
        .resolve(ProviderKeyring)
        .use({ keyId, provider: req.provider }, ({ provider, apiKey }) =>
          adapterForKey(this.registry.getSynthesizer(provider), provider).synthesize({
            ...req,
            provider,
            apiKey,
          }),
        )
    }
    const provider = req.provider ?? this.registry.defaultSynthesizerProvider()
    if (!provider) {
      throw new Error(
        'No audio speech synthesizer registered. Call runAudioAdapters([...]) before synthesizing.',
      )
    }
    const adapter = this.registry.getSynthesizer(provider)
    if (!adapter) {
      throw new Error(`No audio speech synthesizer registered for provider '${provider}'`)
    }
    return adapter.synthesize(req)
  }
}
