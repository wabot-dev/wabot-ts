import { container, singleton } from '@/core/injection'
import { adapterForKey, IKeyInUse, ProviderKeyring } from '@/feature/provider-key/ProviderKeyring'
import { AudioAdapterRegistry } from './AudioAdapterRegistry'
import {
  IAudioSpeechSynthesizer,
  IAudioSynthesizeReq,
  IAudioSynthesizeRes,
} from './IAudioSpeechSynthesizer'

@singleton()
export class UnionAudioSpeechSynthesizer implements IAudioSpeechSynthesizer {
  constructor(private registry: AudioAdapterRegistry) {}

  synthesize(req: IAudioSynthesizeReq): Promise<IAudioSynthesizeRes> {
    return this.use(req, (adapter, key) =>
      adapter.synthesize(key ? { ...req, provider: key.provider, apiKey: key.apiKey } : req),
    )
  }

  /**
   * Do something with the adapter of a provider, and with the key of a user if
   * `keyId` says one.
   *
   * @internal
   */
  async use<T>(
    { provider, keyId }: { provider?: string; keyId?: string },
    run: (adapter: IAudioSpeechSynthesizer, key?: IKeyInUse) => Promise<T>,
  ): Promise<T> {
    if (keyId) {
      return container
        .resolve(ProviderKeyring)
        .use({ keyId, provider }, (key) =>
          run(adapterForKey(this.registry.getSynthesizer(key.provider), key.provider), key),
        )
    }
    provider ??= this.registry.defaultSynthesizerProvider()
    if (!provider) {
      throw new Error(
        'No audio speech synthesizer registered. Call runAudioAdapters([...]) before synthesizing.',
      )
    }
    const adapter = this.registry.getSynthesizer(provider)
    if (!adapter) {
      throw new Error(`No audio speech synthesizer registered for provider '${provider}'`)
    }
    return run(adapter)
  }
}
