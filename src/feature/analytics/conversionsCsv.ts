import { AnalyticsConversion } from './stored/AnalyticsConversion'

const date = (at: number | undefined) => at && new Date(at).toISOString()

const COLUMNS: Record<string, (item: AnalyticsConversion) => unknown> = {
  at: (item) => item.at.toISOString(),
  name: (item) => item.name,
  ref: (item) => item.ref,
  user_id: (item) => item.userId,
  channel: (item) => item.origin?.channel,
  source: (item) => item.origin?.source,
  campaign: (item) => item.origin?.campaign,
  campaign_id: (item) => item.origin?.campaignId,
  ad_group_id: (item) => item.origin?.adGroupId,
  ad_id: (item) => item.origin?.adId,
  keyword: (item) => item.origin?.keyword,
  click_kind: (item) => item.origin?.click?.kind,
  click_id: (item) => item.origin?.click?.id,
  click_at: (item) => date(item.origin?.click?.at),
  landing: (item) => item.origin?.landing,
  certainty: (item) => item.origin?.certainty,
  first_channel: (item) => item.first?.channel,
  first_source: (item) => item.first?.source,
  first_campaign: (item) => item.first?.campaign,
  data: (item) => JSON.stringify(item.values),
}

export function conversionsCsv(items: AnalyticsConversion[]): string {
  const rows = items.map((item) =>
    Object.values(COLUMNS)
      .map((read) => cell(read(item)))
      .join(','),
  )
  return [Object.keys(COLUMNS).join(','), ...rows].join('\r\n')
}

/** The links of the ads are written by anybody, and a spreadsheet runs what starts like a formula. */
function cell(value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}
