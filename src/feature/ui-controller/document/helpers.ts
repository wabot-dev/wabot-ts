export const REDIRECT_MARKER = Symbol.for('wabot.ui.redirect')

export interface UiRedirect {
  readonly [REDIRECT_MARKER]: true
  location: string
  status: number
  /** Send there what the ads wrote in the address of this page too. */
  keepCampaign?: boolean
}

export interface IRedirectOptions {
  /** Default 302. */
  status?: number
  /**
   * Add to `location` what an ad wrote in the address that is left (`gclid`,
   * `utm_source`…), so the next page, and any other tool in it, can read it. Not
   * for an address that is signed, nor for a page that redirects to take them out.
   */
  keepCampaign?: boolean
}

/**
 * Return this from a @view or @action to send an HTTP redirect instead of
 * rendering. Used for the post/redirect/get pattern after form actions.
 */
export function redirect(location: string, options: number | IRedirectOptions = {}): UiRedirect {
  const { status = 302, keepCampaign } = typeof options === 'number' ? { status: options } : options
  return { [REDIRECT_MARKER]: true, location, status, ...(keepCampaign && { keepCampaign }) }
}

export function isRedirect(value: unknown): value is UiRedirect {
  return typeof value === 'object' && value != null && (value as any)[REDIRECT_MARKER] === true
}
