import { AnalyticsDevice } from './stored/AnalyticsEvent'

/** They say who they are, and nobody is behind them. Cubot makes phones. */
const ROBOT =
  /(?<!cu)bot\b|crawl|spider|slurp|headless|lighthouse|prerender|preview|facebookexternalhit|curl|wget|python|node-fetch|axios/i

export function isRobot(userAgent: string | undefined): boolean {
  return !userAgent || ROBOT.test(userAgent)
}

/** An iPad says that it is a Mac, so it counts as one. */
export function deviceOf(userAgent = ''): AnalyticsDevice {
  if (/ipad|tablet|android(?!.*mobile)/i.test(userAgent)) return 'tablet'
  return /mobi|iphone|ipod/i.test(userAgent) ? 'mobile' : 'desktop'
}

/** Browsers do not agree on the names that changed. */
const RENAMED: Record<string, string> = {
  'Africa/Asmara': 'Africa/Asmera',
  'America/Argentina/Buenos_Aires': 'America/Buenos_Aires',
  'America/Argentina/Catamarca': 'America/Catamarca',
  'America/Argentina/Cordoba': 'America/Cordoba',
  'America/Argentina/Jujuy': 'America/Jujuy',
  'America/Argentina/Mendoza': 'America/Mendoza',
  'America/Atikokan': 'America/Coral_Harbour',
  'America/Indiana/Indianapolis': 'America/Indianapolis',
  'America/Kentucky/Louisville': 'America/Louisville',
  'America/Nuuk': 'America/Godthab',
  'Asia/Ho_Chi_Minh': 'Asia/Saigon',
  'Asia/Kathmandu': 'Asia/Katmandu',
  'Asia/Kolkata': 'Asia/Calcutta',
  'Asia/Yangon': 'Asia/Rangoon',
  'Atlantic/Faroe': 'Atlantic/Faeroe',
  'Europe/Kyiv': 'Europe/Kiev',
  'Pacific/Chuuk': 'Pacific/Truk',
  'Pacific/Kanton': 'Pacific/Enderbury',
  'Pacific/Pohnpei': 'Pacific/Ponape',
}

let countries: Map<string, string> | undefined

/** The country of a time zone, as two letters. It takes some 200 ms the first time. */
export function countryOf(timeZone: unknown): string | undefined {
  if (typeof timeZone !== 'string') return undefined
  countries ??= readCountries()
  return countries.get(timeZone) ?? countries.get(RENAMED[timeZone] ?? '')
}

/** What the runtime already knows, so there is no table to keep up to date. */
function readCountries(): Map<string, string> {
  const found = new Map<string, string>()
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
  for (const country of letters.flatMap((a) => letters.map((b) => a + b))) {
    // `AN` no longer exists: it is `CW`.
    if (Intl.getCanonicalLocales(`und-${country}`)[0] !== `und-${country}`) continue
    const locale = new Intl.Locale(`und-${country}`) as Intl.Locale & {
      getTimeZones?(): string[] | undefined
      timeZones?: string[]
    }
    for (const zone of locale.getTimeZones?.() ?? locale.timeZones ?? []) {
      if (!found.has(zone)) found.set(zone, country)
    }
  }
  return found
}
