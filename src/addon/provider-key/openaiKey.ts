import { Secret } from '@/core/secrets'
import { checkOpenaiRealtime } from '@/addon/voice-call/openai/checkOpenaiRealtime'
import { IProviderKeyKind } from '@/feature/provider-key'
import { checkModelsRequest } from './checkModelsRequest'

export interface IOpenaiKeyOptions {
  /**
   * The model that answers the calls, the one of `models().realtime`: the key is
   * accepted only if it can open a session with it. Without it, only the key
   * itself is checked.
   */
  realtime?: string
}

/** OpenAI, for users to bring their own key with `userKeys`: calls, chats, agents and voice notes. */
export function openaiKey({ realtime }: IOpenaiKeyOptions = {}): IProviderKeyKind {
  return {
    provider: 'openai',
    title: 'OpenAI',
    verify: (key: Secret) =>
      realtime
        ? checkOpenaiRealtime(key, realtime)
        : checkModelsRequest('https://api.openai.com/v1/models', {
            Authorization: `Bearer ${key.reveal()}`,
          }),
  }
}
