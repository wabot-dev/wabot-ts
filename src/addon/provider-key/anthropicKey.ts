import { Secret } from '@/core/secrets'
import { IProviderKeyKind } from '@/feature/provider-key'
import { checkModelsRequest } from './checkModelsRequest'

/** Anthropic, for users to bring their own key with `userKeys`: chats and agents. */
export function anthropicKey(): IProviderKeyKind {
  return {
    provider: 'anthropic',
    title: 'Anthropic',
    verify: (key: Secret) =>
      checkModelsRequest('https://api.anthropic.com/v1/models?limit=1', {
        'x-api-key': key.reveal(),
        'anthropic-version': '2023-06-01',
      }),
  }
}
