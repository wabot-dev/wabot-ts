export type VisitChannel =
  | 'paid_search'
  | 'paid_social'
  /** An ad somewhere else: the link says that it was paid. */
  | 'paid_other'
  | 'search'
  | 'social'
  /** An assistant: ChatGPT, Claude, Perplexity… */
  | 'ai'
  | 'email'
  | 'referral'
  | 'direct'
  | 'other'

export type AdClickKind = 'gclid' | 'gbraid' | 'wbraid' | 'fbclid'

/**
 * `exact`: the link, this browser or the signed-in user say so. `probable`: it
 * was worked out from the address and the browser, which two phones of the same
 * network can share.
 */
export type Certainty = 'exact' | 'probable'

/** What the ad platform calls this click. */
export interface IAdClick {
  kind: AdClickKind
  /** As it came: upper and lower case matter. */
  id: string
  /** When it arrived (epoch ms). */
  at: number
}

/** Where a visit came from. Visitors can forge it: for statistics, not to pay anybody. */
export interface IVisitOrigin {
  channel: VisitChannel
  /** `google`, `instagram`, `chatgpt.com`… */
  source?: string
  campaign?: string
  campaignId?: string
  adGroupId?: string
  adId?: string
  keyword?: string
  /** `utm_content` of a link that is not an ad. */
  content?: string
  click?: IAdClick
  /** It came from Facebook or Instagram with no sign of who paid: they mark normal posts too. */
  maybeAd?: boolean
  /** Only the domain. */
  referrer?: string
  /** The page it arrived at, without parameters. Not known of a lead sent before its page was counted. */
  landing?: string
  certainty: Certainty
}
