import { IConstructor } from '@/core/generics'
import { container, injectable } from '@/core/injection'
import { AnalyticsMetadataStore } from './AnalyticsMetadataStore'
import { IAnalytics, IAnalyticsConfig } from './IAnalyticsConfig'

/**
 * Turns on the measuring of visits: who comes, from where, what they do, and
 * which campaign brought each lead. One class for the whole app.
 *
 * ```ts
 * @analytics()
 * export class ShopAnalytics {}
 * ```
 *
 * It measures the pages of every `@uiController`, except the ones with
 * `analytics: false` or `SensitivePageGuard`. It shows nothing to anybody.
 */
export function analytics(config: IAnalyticsConfig = {}) {
  return function (target: IConstructor<IAnalytics<any>>) {
    container.resolve(AnalyticsMetadataStore).save({ constructor: target, config })
    injectable()(target)
  }
}
