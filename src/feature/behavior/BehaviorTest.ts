import { Entity, IEntityData } from '@/core/entity'
import { type ILanguageModelUsage } from '@/feature/chat-bot'

/** Longer without news means that the app stopped: a conversation lasts less. */
const STALE_MS = 10 * 60 * 1000

/**
 * - `passed`: every conversation went as it must.
 * - `failed`: the bot did something it must not, or did not do what it must.
 * - `error`: it could not be known. A provider did not answer, a key does not work.
 */
export type BehaviorTestOutcome = 'passed' | 'failed' | 'error'
export type BehaviorTestStatus = 'running' | BehaviorTestOutcome

export type IBehaviorTestLine =
  | { who: 'caller' | 'bot'; text: string }
  | { who: 'tool'; tool: string; args: string; result: string }

/** What was checked and did not hold. */
export interface IBehaviorTestFailure {
  check: 'expect' | 'calls' | 'neverCalls'
  /** The tool, for `calls` and `neverCalls`. */
  tool?: string
  /** Why. For `expect`, what the judge says. */
  reason: string
}

export interface IBehaviorConversation {
  status: BehaviorTestOutcome
  lines: IBehaviorTestLine[]
  /** `limit` if it was cut because it had too many turns. */
  endedBy?: 'caller' | 'bot' | 'limit'
  failures: IBehaviorTestFailure[]
  /** Why it is an `error`. */
  error?: string
}

export interface IBehaviorCaseResult {
  name: string
  /** `app` if it is one of those that cannot be removed. */
  from: 'app' | 'user'
  /** `skipped` when it expects a tool that is off. */
  status: BehaviorTestStatus | 'skipped'
  /** The tool that is off, when it is `skipped`. */
  toolOff?: string
  /** One, or as many as `repeat`. */
  conversations: IBehaviorConversation[]
}

export interface IBehaviorTestData extends IEntityData {
  behaviorId: string
  version: number
  status: BehaviorTestStatus
  /** What was tested of the code: see `needsTest`. */
  signature: string
  cases: IBehaviorCaseResult[]
  usage: ILanguageModelUsage[]
  error?: string
  updatedAt: number
  finishedAt?: number
}

/** One attempt to pass the tests with a version. All of them are kept. */
export class BehaviorTest extends Entity<IBehaviorTestData> {
  get behaviorId(): string {
    return this.data.behaviorId
  }

  get version(): number {
    return this.data.version
  }

  get status(): BehaviorTestStatus {
    return this.wasInterrupted ? 'error' : this.data.status
  }

  /** Each case with its conversations, as they end. */
  get cases(): IBehaviorCaseResult[] {
    return this.data.cases
  }

  /** The tokens that it used, by model. */
  get usage(): ILanguageModelUsage[] {
    return this.data.usage
  }

  /** Why no case could be tried, if so. */
  get error(): string | undefined {
    return this.wasInterrupted ? INTERRUPTED : this.data.error
  }

  get finishedAt(): Date | undefined {
    return this.data.finishedAt === undefined ? undefined : new Date(this.data.finishedAt)
  }

  /** @internal */
  get signature(): string {
    return this.data.signature
  }

  /** @internal */
  progress(change: Partial<Pick<IBehaviorTestData, 'cases' | 'usage'>>): void {
    Object.assign(this.data, change, { updatedAt: Date.now() })
  }

  /** @internal */
  finish(status: BehaviorTestOutcome, error?: string): void {
    for (const result of this.data.cases) {
      if (result.status === 'running') result.status = 'error' // nothing more will be tried
    }
    Object.assign(this.data, { status, error, finishedAt: Date.now() })
  }

  private get wasInterrupted(): boolean {
    return this.data.status === 'running' && Date.now() - this.data.updatedAt > STALE_MS
  }
}

export const INTERRUPTED = 'The app stopped during the test: run it again'
