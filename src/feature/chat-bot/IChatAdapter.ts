import { Secret } from '@/core/secrets'
import { IMindsetModelRef, IMindsetTool } from '@/feature/mindset'
import { IChatItem } from './IChatItem'
import { ILanguageModelUsage } from './ILanguageModelUsage'

export interface IChatAdapterNextItemsReq {
  models: IMindsetModelRef[]
  systemPrompt: string
  tools: IMindsetTool[]
  prevItems: IChatItem[]
  /** The key of a user to use instead of the app's, for this request only. */
  apiKey?: Secret
}

export interface IChatAdapterNextItemsRes {
  nextItems: IChatItem[]
  usage: ILanguageModelUsage
}

export interface IChatAdapter {
  /**
   * It uses the `apiKey` of each request when there is one. Without it, the
   * adapter is not used with the keys of users.
   */
  readonly acceptsApiKey?: boolean
  nextItems(req: IChatAdapterNextItemsReq): Promise<IChatAdapterNextItemsRes>
}
