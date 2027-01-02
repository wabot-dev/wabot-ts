import { cleanText } from '../cleanText'
import { AdClickKind, IAdClick, IVisitOrigin, VisitChannel } from './IVisitOrigin'
import { isMeta, kindOfSource, sourceName, sourceOfDomain } from './sources'

/** In the order they count. `gbraid` and `wbraid` come from iPhones, without a `gclid`. */
const CLICKS: AdClickKind[] = ['gclid', 'gbraid', 'wbraid', 'fbclid']

/** All that is read of an address. Nothing else of it is ever stored. */
export const CAMPAIGN_PARAMETERS: readonly string[] = [
  ...CLICKS,
  'gad_source',
  'gad_campaignid',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_id',
  'utm_term',
  'utm_content',
]

/** The platforms do not say how long it can be, and a piece of one is worth nothing. */
const MAX_CLICK = 1000
const MAX_TEXT = 200
/** The rule of Google Analytics for what was paid. */
const PAID = /^(.*cp.*|ppc|retargeting|paid.*)$/

/**
 * What the parameters of an address say about who brought this visit;
 * `undefined` if nothing. `from` is the domain that it came from, if known.
 */
export function readCampaign(
  params: URLSearchParams,
  landing: string | undefined,
  at: number,
  from?: string,
): IVisitOrigin | undefined {
  const text = (name: string) => cleanText(params.get(name), MAX_TEXT)
  const click = readClick(params, at)
  const utmSource = text('utm_source')
  const medium = text('utm_medium')?.toLowerCase()
  const campaign = text('utm_campaign')
  const gadCampaign = text('gad_campaignid')
  const campaignId = text('utm_id') ?? gadCampaign
  const term = text('utm_term')
  const content = text('utm_content')
  const source = utmSource && sourceName(utmSource)

  const google = (click && click.kind !== 'fbclid') || !!gadCampaign || params.has('gad_source')
  const meta = !google && (click?.kind === 'fbclid' || (!!source && isMeta(source)))
  if (!google && !meta && !source && !medium && !campaign && !campaignId) return undefined

  const paid = google || (!!medium && PAID.test(medium))
  const channel = paid
    ? paidChannel(google, meta, source)
    : meta && !medium
      ? 'social'
      : freeChannel(source, medium)
  const origin: IVisitOrigin = { channel, ...(landing && { landing }), certainty: 'exact' }
  const name =
    source ?? (google ? 'google' : from ? sourceOfDomain(from) : meta ? 'meta' : undefined)
  if (name) origin.source = name
  if (campaign) origin.campaign = campaign
  if (campaignId) origin.campaignId = campaignId
  if (term) origin[paid && meta ? 'adGroupId' : 'keyword'] = term
  if (content) origin[paid ? 'adId' : 'content'] = content
  if (click) origin.click = click
  if (meta && !paid && click) origin.maybeAd = true
  if (from) origin.referrer = from
  return origin
}

export interface IArrival {
  /** The address of the page, with its parameters. */
  url: URL
  /** As the browser gives it: whole if it is of this same site. */
  referrer?: string
  landing: string
  at: number
  /** Domains that never count as an origin. */
  ignore?: readonly string[]
}

/** Who brought a visit that starts here. */
export function readOrigin(arrival: IArrival): IVisitOrigin {
  const { url, landing, at } = arrival
  const from = externalDomain(arrival)
  const campaign = readCampaign(url.searchParams, landing, at, from)
  if (campaign) return campaign
  if (!from) return { channel: 'direct', landing, certainty: 'exact' }
  const channel: VisitChannel = kindOfSource(from) ?? 'referral'
  return { channel, source: sourceOfDomain(from), referrer: from, landing, certainty: 'exact' }
}

/** The previous page, when the browser says which one of this site it was. */
export function ownReferrer({
  url,
  referrer,
}: Pick<IArrival, 'url' | 'referrer'>): URL | undefined {
  const from = parse(referrer)
  return from && sameSite(from.hostname, url.hostname) ? from : undefined
}

/** Whether two visits were brought by the same link. */
export function sameCampaign(a: IVisitOrigin, b: IVisitOrigin): boolean {
  if (a.click || b.click) return a.click?.kind === b.click?.kind && a.click?.id === b.click?.id
  return (
    a.channel === b.channel &&
    a.source === b.source &&
    a.campaign === b.campaign &&
    a.campaignId === b.campaignId &&
    a.adId === b.adId
  )
}

function readClick(params: URLSearchParams, at: number): IAdClick | undefined {
  for (const kind of CLICKS) {
    const id = params.get(kind)
    if (id && id.length <= MAX_CLICK && cleanText(id, MAX_CLICK) === id) return { kind, id, at }
  }
  return undefined
}

function paidChannel(google: boolean, meta: boolean, source: string | undefined): VisitChannel {
  if (google) return 'paid_search'
  if (meta) return 'paid_social'
  const kind = source && kindOfSource(source)
  if (kind === 'search') return 'paid_search'
  return kind === 'social' ? 'paid_social' : 'paid_other'
}

function freeChannel(source: string | undefined, medium: string | undefined): VisitChannel {
  if (medium && /^(e-?mail|newsletter)$/.test(medium)) return 'email'
  if (medium && /^(social|social-network|social-media|sm)$/.test(medium)) return 'social'
  const kind = source && kindOfSource(source)
  if (kind) return kind
  return medium === 'referral' ? 'referral' : 'other'
}

/** The domain of the other site that it comes from. */
export function externalDomain({
  url,
  referrer,
  ignore = [],
}: Omit<IArrival, 'landing' | 'at'>): string | undefined {
  const from = parse(referrer)
  if (!from?.hostname || sameSite(from.hostname, url.hostname)) return undefined
  const domain = from.hostname.toLowerCase().replace(/^www\./, '')
  if (ignore.some((other) => domain === other || domain.endsWith(`.${other}`))) return undefined
  return cleanText(domain, MAX_TEXT)
}

function sameSite(a: string, b: string): boolean {
  return a.replace(/^www\./, '') === b.replace(/^www\./, '')
}

function parse(address: string | undefined): URL | undefined {
  if (!address) return undefined
  try {
    return new URL(address)
  } catch {
    return undefined
  }
}
