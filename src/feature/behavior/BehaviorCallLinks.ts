import type { IConstructor } from '@/core/generics'
import type { IMindset } from '@/feature/mindset'

export interface ITestCallOptions {
  /** Who calls: `connection.from`. By default, `test`. */
  caller?: string
  /** What `Auth` gives in this call. */
  auth?: object
  /** The app hangs up after this time. Default 10 minutes. */
  maxSeconds?: number
  /** How long the link waits to be used. Default 1 minute. */
  ttlSeconds?: number
  /** The `path` of the `@webVoice` that answers. Needed only if there are several. */
  path?: string
}

/** A link to talk to a version from a page. */
export interface ITestCallLink {
  callId: string
  /** Give it to `startVoiceCall` in the page. */
  url: string
  expiresAt: Date
  maxSeconds: number
}

/** Who makes them: the channel of calls from the web, which registers itself here. */
export interface IBehaviorCallLinks {
  createTest(
    asked: ITestCallOptions & {
      behavior: { id: string; version: number }
      mindset: IConstructor<IMindset>
      metadata: Record<string, string>
    },
  ): Promise<ITestCallLink>
}

/** @internal */
export const BEHAVIOR_CALL_LINKS = Symbol('wabot:behavior-call-links')
