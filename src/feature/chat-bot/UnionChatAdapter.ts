import { container, singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import { IMindsetModelRef } from '@/feature/mindset'
import { ProviderKeyFailedError } from '@/feature/provider-key'
import { adapterForKey, ProviderKeyring } from '@/feature/provider-key/ProviderKeyring'
import { ChatAdapterRegistry } from './ChatAdapterRegistry'
import { IChatAdapter, IChatAdapterNextItemsReq, IChatAdapterNextItemsRes } from './IChatAdapter'
import { isWorthAnotherModel } from './isWorthAnotherModel'

/** Models in a row of the same provider and key: one request to its adapter. */
interface IProviderGroup {
  /** Undefined if it is the one of the key. */
  provider?: string
  keyId?: string
  entries: IMindsetModelRef[]
}

@singleton()
export class UnionChatAdapter implements IChatAdapter {
  private logger = new Logger('wabot:union-chat-adapter')

  constructor(private registry: ChatAdapterRegistry) {}

  async nextItems(req: IChatAdapterNextItemsReq): Promise<IChatAdapterNextItemsRes> {
    if (this.registry.size() === 0) {
      throw new Error(
        'No chat adapters registered. Call runChatAdapters([...]) before sending messages.',
      )
    }
    if (req.models.length === 0) {
      throw new Error('UnionChatAdapter received empty models list')
    }

    const groups = this.groupByProvider(req.models)
    let lastError: unknown

    for (const group of groups) {
      const { provider, keyId } = group
      if (!keyId && !this.registry.get(provider!)) {
        this.logger.warn(`No adapter registered for provider '${provider}', skipping group`)
        continue
      }
      try {
        return await this.request(group, req)
      } catch (err) {
        // Another model may have another key, or be of the app.
        if (!isWorthAnotherModel(err) && !(err instanceof ProviderKeyFailedError)) {
          throw err
        }
        this.logger.warn(
          `${keyId ? `Key ${keyId}` : `Adapter for provider '${provider}'`} failed, trying next group`,
          err instanceof Error ? { message: err.message } : { err },
        )
        lastError = err
      }
    }

    throw lastError ?? new Error('No adapter could handle the request')
  }

  private request(
    { provider, keyId, entries: models }: IProviderGroup,
    req: IChatAdapterNextItemsReq,
  ): Promise<IChatAdapterNextItemsRes> {
    if (!keyId) return this.registry.get(provider!)!.nextItems({ ...req, models })
    return container
      .resolve(ProviderKeyring)
      .use({ keyId, provider }, ({ provider, apiKey }) =>
        adapterForKey(this.registry.get(provider), provider).nextItems({ ...req, models, apiKey }),
      )
  }

  private groupByProvider(models: IMindsetModelRef[]): IProviderGroup[] {
    const fallbackProvider = this.registry.defaultProvider()
    const groups: IProviderGroup[] = []
    for (const ref of models) {
      const { keyId } = ref
      const provider = ref.provider ?? (keyId ? undefined : fallbackProvider)
      if (!provider && !keyId) continue
      const last = groups[groups.length - 1]
      if (last && last.provider === provider && last.keyId === keyId) {
        last.entries.push(ref)
      } else {
        groups.push({ provider, keyId, entries: [ref] })
      }
    }
    return groups
  }
}
