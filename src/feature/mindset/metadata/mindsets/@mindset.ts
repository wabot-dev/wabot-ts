import { type IConstructor } from '@/core/generics'
import { container, injectable } from '@/core/injection'
import { BehaviorMetadataStore } from '@/feature/behavior/BehaviorMetadataStore'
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
    if (config?.behavior) container.resolve(BehaviorMetadataStore).save(target, config.behavior)
    injectable()(target)
  }
}
