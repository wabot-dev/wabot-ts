import { CAMPAIGN_PARAMETERS } from './readOrigin'

export interface ICampaignLink {
  /** Who shares it: `newsletter`, `whatsapp`, `instagram`. */
  source: string
  /** How: `email`, `social`, `cpc` if it is an ad. */
  medium?: string
  campaign?: string
  /** Which link of the same message: `header`, `button`. */
  content?: string
}

/**
 * A link that says where its visits come from, for what is shared in places that
 * do not (WhatsApp, an email). It takes a whole address or a path.
 */
export function campaignUrl(
  link: string,
  { source, medium, campaign, content }: ICampaignLink,
): string {
  const [target, hash] = splitOnce(link, '#')
  const [path, query] = splitOnce(target, '?')
  const params = new URLSearchParams(query)
  const values = { source, medium, campaign, content }
  for (const [name, value] of Object.entries(values)) if (value) params.set(`utm_${name}`, value)
  return `${path}?${params}${hash && `#${hash}`}`
}

/** `location` with what the ads wrote in the address that is left, unless it already says it. */
export function withCampaignOf(location: string, left: URLSearchParams): string {
  const [target, hash] = splitOnce(location, '#')
  const said = new URLSearchParams(splitOnce(target, '?')[1])
  const added = new URLSearchParams()
  for (const name of CAMPAIGN_PARAMETERS) {
    const value = left.get(name)
    if (value && !said.has(name)) added.set(name, value)
  }
  if (added.size === 0) return location
  // Added at the end, so what was there stays as it was written.
  return `${target}${target.includes('?') ? '&' : '?'}${added}${hash && `#${hash}`}`
}

function splitOnce(text: string, by: string): [string, string] {
  const at = text.indexOf(by)
  return at === -1 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)]
}
