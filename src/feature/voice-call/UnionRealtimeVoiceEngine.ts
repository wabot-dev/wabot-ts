import { container, singleton } from '@/core/injection'
import { adapterForKey, ProviderKeyring } from '@/feature/provider-key/ProviderKeyring'
import { RealtimeVoiceEngineRegistry } from './RealtimeVoiceEngineRegistry'
import {
  IRealtimeVoiceEngine,
  IRealtimeVoiceEngineSession,
  IRealtimeVoiceSessionConfig,
} from './IRealtimeVoiceEngine'

@singleton()
export class UnionRealtimeVoiceEngine implements IRealtimeVoiceEngine {
  constructor(private registry: RealtimeVoiceEngineRegistry) {}

  async open(config: IRealtimeVoiceSessionConfig): Promise<IRealtimeVoiceEngineSession> {
    const { keyId } = config
    if (keyId) return this.openWithKey(keyId, config)
    const provider = config.provider ?? this.registry.defaultProvider()
    if (!provider) {
      throw new Error(
        'No realtime voice engine registered. Call runRealtimeVoiceEngines([...]) before starting a call.',
      )
    }
    const engine = this.registry.get(provider)
    if (!engine) {
      throw new Error(`No realtime voice engine registered for provider '${provider}'`)
    }
    return engine.open(config)
  }

  private openWithKey(
    keyId: string,
    config: IRealtimeVoiceSessionConfig,
  ): Promise<IRealtimeVoiceEngineSession> {
    return container
      .resolve(ProviderKeyring)
      .use({ keyId, provider: config.provider }, async ({ provider, apiKey, report }) => {
        const engine = adapterForKey(this.registry.get(provider), provider)
        const session = await engine.open({ ...config, provider, apiKey })
        // A key without credit opens the session: it fails when the bot is to speak.
        const onError = session.onError.bind(session)
        session.onError = (listener) =>
          onError((error) => {
            void report(error)
            listener(error)
          })
        return session
      })
  }
}
