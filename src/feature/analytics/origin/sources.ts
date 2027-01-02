export type SourceKind = 'search' | 'social' | 'ai' | 'email'

/** Each matches a domain (any subdomain of it), or the name a link gives in `utm_source`. */
const KNOWN: [SourceKind, RegExp][] = [
  // Before the search engines: some live in their domains.
  [
    'ai',
    /(^|\.)(chatgpt\.com|chat\.openai\.com|openai|claude\.ai|perplexity(\.ai)?|gemini(\.google\.com)?|copilot(\.microsoft\.com)?|grok\.com|chat\.deepseek\.com|chat\.mistral\.ai|meta\.ai|you\.com|poe\.com)$/,
  ],
  [
    'email',
    /(^|\.)(mail\.google\.com|com\.google\.android\.gm|gmail|outlook\.(live|office|office365)\.com|outlook|mail\.yahoo\.com|newsletter|mailchimp|email)$/,
  ],
  [
    'search',
    /^google(\.[a-z]{2,3}){0,2}$|(^|\.)(com\.google\.android\.googlequicksearchbox|bing(\.com)?|duckduckgo(\.com)?|search\.yahoo\.com|yahoo|ecosia(\.org)?|search\.brave\.com|startpage\.com|qwant\.com|baidu(\.com)?|yandex(\.[a-z]{2,3})?|naver(\.com)?)$/,
  ],
  [
    'social',
    /(^|\.)(facebook(\.com)?|fb\.com|instagram(\.com)?|messenger(\.com)?|threads(\.net|\.com)?|whatsapp(\.com)?|wa\.me|t\.me|telegram(\.org|\.me)?|t\.co|twitter(\.com)?|x\.com|linkedin(\.com)?|lnkd\.in|com\.linkedin\.android|tiktok(\.com)?|youtube(\.com)?|youtu\.be|pinterest(\.[a-z]{2,3}){0,2}|reddit(\.com)?|snapchat(\.com)?|bsky\.app)$/,
  ],
]

/** What Meta writes in `{{site_source_name}}`, and other short names. */
const ALIASES: Record<string, string> = {
  fb: 'facebook',
  ig: 'instagram',
  msg: 'messenger',
  an: 'audience_network',
  th: 'threads',
}

const META = /^(facebook|instagram|messenger|audience_network|threads|meta)$/

export function kindOfSource(source: string): SourceKind | undefined {
  return KNOWN.find(([, pattern]) => pattern.test(source))?.[0]
}

/** Lower case, and one name for each: `fb` is `facebook`. */
export function sourceName(source: string): string {
  const name = source.toLowerCase()
  return ALIASES[name] ?? name
}

export function isMeta(source: string): boolean {
  return META.test(source)
}

/** `facebook.com` and `l.facebook.com` → `facebook`, as the links of the ads say it. */
export function sourceOfDomain(domain: string): string {
  const kind = kindOfSource(domain)
  if (kind !== 'search' && kind !== 'social') return domain
  const known = /(?:^|\.)(google|bing|facebook|instagram|linkedin|tiktok|youtube|pinterest)\./
  return known.exec(`${domain}.`)?.[1] ?? domain
}
