import type { IToolSchema } from '@/feature/tool'

/** Name of the built-in tool the model can call to end the call. */
export const END_CALL_TOOL_NAME = 'end_call'

export const END_CALL_TOOL: IToolSchema = {
  language: 'english',
  name: END_CALL_TOOL_NAME,
  description:
    'End the phone call. Only call this after you have answered the caller and said goodbye: nothing that you say later is heard.',
  parameters: [],
}

/** Name of the built-in tool the model calls to go on listening, without saying anything. */
export const WAIT_TOOL_NAME = 'wait_for_user'

export const WAIT_TOOL: IToolSchema = {
  language: 'english',
  name: WAIT_TOOL_NAME,
  description:
    'Say nothing and keep listening. Call it, without a word before or after, when the caller has not finished: they only hesitated ("umm", "let me think"), or what was heard is silence, noise or speech that is not for you. Not for a request that you did not understand: ask about it.',
  parameters: [],
}

const CHECK =
  'Not yet: the caller is still on the line. If you have not answered what they asked, or not said goodbye, do it now. If you did both, call end_call again without saying anything.'

/** In a noisy line, where the caller seems to speak all the time, the bot can still hang up. */
const MAX_CHECKS = 3

/**
 * When the bot may hang up. Some models use a tool right after announcing what
 * they are going to say ("Let me answer that carefully"), and say it once they
 * have its result. With this tool there is no later: the caller, maybe asking
 * for help, would hear the line go dead. So the first time they are asked.
 */
export class EndCall {
  private asked = false
  private checks = 0

  /** The model wants to end the call. Returns what to tell it, or nothing if the call ends. */
  check(): string | undefined {
    if (this.asked || this.checks >= MAX_CHECKS) return undefined
    this.asked = true
    this.checks++
    return CHECK
  }

  /** The caller said something else, that nobody has answered yet. */
  callerSpoke(): void {
    this.asked = false
  }
}
