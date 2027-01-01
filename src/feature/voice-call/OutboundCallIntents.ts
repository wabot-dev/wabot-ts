import { randomUUID } from 'node:crypto'
import { singleton } from '@/core/injection'

export interface IOutboundCallIntent {
  greeting?: string
  voice?: string
}

/** By then the call was answered, or it never will be. */
const FORGET_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * One-shot store bridging `initiate()` to the webhook: when a call is dialed we
 * stash its greeting under a token, pass the token through Twilio, and the
 * media stream redeems it once — keeping instructions off the wire. The ones of
 * the calls that nobody answers are forgotten after a day.
 */
@singleton()
export class OutboundCallIntents {
  /** In the order they were made. */
  private intents = new Map<string, { intent: IOutboundCallIntent; madeAt: number }>()

  create(intent: IOutboundCallIntent): string {
    this.forgetOld()
    const id = randomUUID()
    this.intents.set(id, { intent, madeAt: Date.now() })
    return id
  }

  take(id: string): IOutboundCallIntent | undefined {
    const found = this.intents.get(id)
    this.intents.delete(id)
    return found?.intent
  }

  private forgetOld(): void {
    for (const [id, { madeAt }] of this.intents) {
      if (Date.now() - madeAt < FORGET_AFTER_MS) return
      this.intents.delete(id)
    }
  }
}
