import { type IConstructor } from '@/core/generics'
import { container, injectable } from '@/core/injection'
import { ProviderKeyKindStore } from '@/feature/provider-key/ProviderKeyKindStore'
import { type IMindset } from '../../IMindset'
import { MindsetMetadataStore } from '../MindsetMetadataStore'

import { type IMindsetConfig } from './IMindsetConfig'

export function mindset(config?: IMindsetConfig) {
  return function (target: IConstructor<IMindset>) {
    const store = container.resolve(MindsetMetadataStore)
    store.saveMindsetMetadata({
      constructor: target,
      config,
    })
    if (config?.userKeys) container.resolve(ProviderKeyKindStore).save(target, config.userKeys)
    injectable()(target)
  }
}
