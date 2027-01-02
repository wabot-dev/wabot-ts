import { IConstructor } from '@/core/generics'
import { singleton } from '@/core/injection'
import { modelInfo } from '@/core/validation'
import { IAnalytics, IAnalyticsConfig } from './IAnalyticsConfig'

export interface IAnalyticsMetadata {
  constructor: IConstructor<IAnalytics<any>>
  config: IAnalyticsConfig
}

/** The longest that Chrome keeps a cookie. */
const MAX_COOKIE_DAYS = 400

@singleton()
export class AnalyticsMetadataStore {
  private items = new Map<Function, IAnalyticsMetadata>()
  private chosen?: IAnalyticsMetadata

  save(metadata: IAnalyticsMetadata): void {
    check(metadata)
    this.items.set(metadata.constructor, metadata)
  }

  /** The analytics of the app; `undefined` if it has none. */
  active(): IAnalyticsMetadata | undefined {
    if (this.chosen) return this.chosen
    if (this.items.size > 1) {
      const names = [...this.items.keys()].map(({ name }) => name).join(', ')
      throw new Error(`Only one class can have @analytics, and there are several: ${names}`)
    }
    return this.items.values().next().value
  }

  /** @internal For the tests of an app, where each one may bring its own. */
  choose(constructor: IConstructor<any>): IAnalyticsMetadata {
    const metadata = this.items.get(constructor)
    if (!metadata) throw new Error(`${constructor.name} must be decorated with @analytics`)
    this.chosen = metadata
    return metadata
  }
}

/** What is wrong is known at startup, and not when the first visitor arrives. */
function check({ constructor: { name, prototype }, config }: IAnalyticsMetadata): void {
  const { visitorData, events, remember, keepDays, timeZone } = config
  const fail = (problem: string) => {
    throw new Error(`@analytics on ${name}: ${problem}`)
  }
  const has = typeof prototype.visitorData === 'function'
  if (has && !visitorData) fail('it has visitorData(), so say its class in `visitorData`')
  if (!has && visitorData) fail('`visitorData` needs the method visitorData(), which gives it')
  for (const model of [visitorData, ...Object.values(events ?? {})]) {
    if (model && Object.keys(modelInfo(model).properties).length === 0) {
      fail(`${model.name} has no validators, so nothing of it would be stored`)
    }
  }
  if (typeof remember === 'object' && !isDays(remember.days, MAX_COOKIE_DAYS)) {
    fail(`remember.days goes from 1 to ${MAX_COOKIE_DAYS}`)
  }
  if (keepDays !== undefined && !isDays(keepDays, 3650)) fail('keepDays goes from 1 to 3650')
  try {
    new Intl.DateTimeFormat('en', { timeZone })
  } catch {
    fail(`'${timeZone}' is not a time zone, as America/Bogota`)
  }
}

function isDays(value: unknown, max: number): boolean {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max
}

/** What a page may ask for, whatever it sends; `undefined` if it is none. */
export function readLevel(value: unknown): 'none' | 'visit' | { days: number } | undefined {
  if (value === 'none' || value === 'visit') return value
  const days = (value as { days?: unknown } | null | undefined)?.days
  return isDays(days, MAX_COOKIE_DAYS) ? { days: days as number } : undefined
}
