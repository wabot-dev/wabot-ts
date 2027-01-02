import {
  AnalyticsConversion,
  AnalyticsConversionRepository,
  IAnalyticsConversionFilter,
  IAnalyticsConversionQueries,
} from '@/feature/analytics'
import { memExtension, MemoryRepositoryExtension } from '@/feature/repository'
import { contains, groupBy } from './memory'

/** In-memory queries of {@link AnalyticsConversionRepository}. Registers itself on import. */
@memExtension(AnalyticsConversionRepository)
export class AnalyticsConversionMemoryQueries
  extends MemoryRepositoryExtension<AnalyticsConversion>
  implements IAnalyticsConversionQueries
{
  search: IAnalyticsConversionQueries['search'] = async (filter, { limit, before }) =>
    this.filtered(filter)
      .filter((item) => before === undefined || item.at.getTime() < before)
      .reverse()
      .slice(0, limit)
      .map((item) => this.clone(item))

  countByCampaign: IAnalyticsConversionQueries['countByCampaign'] = async (filter) => {
    const keyed = this.filtered(filter).map(({ name, origin }) => {
      const { channel, source, campaign, campaignId, maybeAd, certainty } = origin ?? {}
      return { name, channel, source, campaign, campaignId, maybeAd, certainty }
    })
    return groupBy(keyed, (key) => JSON.stringify(key)).map((same) => ({
      ...JSON.parse(JSON.stringify(same[0])),
      times: same.length,
    }))
  }

  findOf: IAnalyticsConversionQueries['findOf'] = async (who) =>
    this.inOrder()
      .filter((item) => ('ref' in who ? item.ref === who.ref : item.userId === who.userId))
      .map((item) => this.clone(item))

  private filtered({ from, to, name, own }: IAnalyticsConversionFilter): AnalyticsConversion[] {
    return this.inOrder()
      .filter((item) => item.day >= from && item.day <= to)
      .filter((item) => contains(item['data'], { name, own }))
  }

  private inOrder(): AnalyticsConversion[] {
    return [...this.items.values()].sort((a, b) => a.at.getTime() - b.at.getTime())
  }
}
