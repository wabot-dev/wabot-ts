/** Of silence after which the bot asks if they are still there, when the app does not say. */
export const SILENCE_SECONDS = 10
/** They asked for a moment: it is not forever. */
const MAX_WAITS = 12

/** Like the digits of the keypad, the model is told what happens in the line. */
export const askIfThere = (seconds: number) =>
  `Nobody has said anything for ${seconds} seconds. If you already said goodbye, call end_call without saying anything. If they asked you to wait, call wait_for_user. If not, ask if they are still there.`

/**
 * What to do when nobody speaks: a phone left off the hook, or a goodbye after
 * which neither of the two hangs up. Each minute is paid.
 */
export class Silence {
  private since = Date.now()
  private wasAsked = false
  private waits = 0

  constructor(private limitMs: number) {}

  /** Somebody speaks, or is about to. */
  isBroken(): void {
    this.since = Date.now()
  }

  /** The caller is there. */
  callerSpoke(): void {
    this.isBroken()
    this.wasAsked = false
    this.waits = 0
  }

  /** The bot was asked, and prefers to go on waiting. */
  botWaits(): void {
    if (this.wasAsked && ++this.waits <= MAX_WAITS) this.wasAsked = false
  }

  /** Call it now and then. */
  next(): 'ask' | 'goodbye' | undefined {
    if (Date.now() - this.since < this.limitMs) return undefined
    this.isBroken()
    if (this.wasAsked) return 'goodbye'
    this.wasAsked = true
    return 'ask'
  }
}
