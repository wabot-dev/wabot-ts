import { runDetached } from '@/core/async-scope'
import { singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import { AnalyticsEvent } from './stored/AnalyticsEvent'
import { AnalyticsEventRepository } from './stored/AnalyticsEventRepository'

const WRITE_EVERY_MS = 2000
const WRITE_AT = 500
const MAX_WAITING = 10_000
/** A database that restarts loses nothing; what does not get in by then is not going to. */
const GIVE_UP_MS = 5 * 60_000
const RETRY_MS = 5000
const LOG_EVERY_MS = 60_000

/**
 * Stores what is measured apart from who measures it: nobody waits, a failure
 * stays in the log, and it uses connections of its own, never the one of the
 * transaction of an action.
 */
@singleton()
export class AnalyticsWriter {
  private logger = new Logger('wabot:analytics')
  private waiting: AnalyticsEvent[] = []
  private timer?: ReturnType<typeof setTimeout>
  private writing: Promise<void> = Promise.resolve()
  private last: Promise<void> = Promise.resolve()
  private loggedAt = 0

  constructor(private events: AnalyticsEventRepository) {}

  /** With others, within two seconds. */
  add(event: AnalyticsEvent): void {
    if (this.waiting.length >= MAX_WAITING) return
    this.waiting.push(event)
    if (this.waiting.length >= WRITE_AT) void this.write()
    else this.wait()
  }

  /** Right now, and one after the other. */
  do(task: () => Promise<void>, startedAt = Date.now()): void {
    this.last = runDetached(async () => {
      await this.last
      try {
        await task()
      } catch (error) {
        this.failed(error)
        if (Date.now() - startedAt > GIVE_UP_MS) return
        unref(setTimeout(() => this.do(task, startedAt), RETRY_MS))
      }
    })
  }

  /** Until all that was measured so far is stored. */
  async flush(): Promise<void> {
    await this.last
    await this.write()
  }

  failed(error: unknown): void {
    if (Date.now() - this.loggedAt < LOG_EVERY_MS) return
    this.loggedAt = Date.now()
    this.logger.error('could not store what was measured (the app goes on without it)', error)
  }

  private wait(): void {
    this.timer ??= unref(setTimeout(() => void this.write(), WRITE_EVERY_MS))
  }

  private write(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    this.writing = this.writing.then(() => this.writeWaiting())
    return this.writing
  }

  private async writeWaiting(): Promise<void> {
    const events = this.waiting
    if (events.length === 0) return
    this.waiting = []
    try {
      await runDetached(() => this.events.insertMany(events))
    } catch (error) {
      this.failed(error)
      const since = Date.now() - GIVE_UP_MS
      this.waiting.unshift(...events.filter((event) => event.at.getTime() > since))
      if (this.waiting.length > 0) this.wait()
    }
  }
}

/** So a script that is done can end. */
function unref(timer: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> {
  ;(timer as { unref?: () => void }).unref?.()
  return timer
}
