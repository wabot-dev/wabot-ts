import type { IToolSchema } from '@/feature/tool'

/** Name of the built-in tool the model can call to end the call. */
export const END_CALL_TOOL_NAME = 'end_call'

/**
 * It does not hang up at once. Some models say what they are about to do before
 * using any tool ("I will end the call with a short goodbye"), or announce an
 * answer that they would give after it. So they use it without a word, and then
 * they are asked for their last words, without tools to announce.
 */
export const END_CALL_TOOL: IToolSchema = {
  language: 'english',
  name: END_CALL_TOOL_NAME,
  description:
    'End the call. Call it as soon as the conversation is over: they say goodbye, or need nothing else. Say nothing before it, not even goodbye: right after it you say your last words, and then the line is cut.',
  parameters: [],
}

/** What the model gets from it. */
export const ENDING = '{"status":"ending"}'

/** The instructions of the answer that says the last words, after those of the bot. */
export function lastWords(instructions: string, isSomebodyThere = true): string {
  const why = isSomebodyThere
    ? 'These are the last words that the caller hears from you. Only if they asked something that you have not answered, answer it. Then say goodbye'
    : 'Nobody has said anything for a while. In case they still hear you, say goodbye'
  return `${instructions}

# The call ends after this

${why} as people do on the phone: in one short sentence, in the language of the call, without repeating what you already said. Ask nothing, and do not say that you are going to say goodbye or to end the call.`
}

/**
 * The same, to answer what the caller says after them. Without it, a "bye" said
 * far from the phone is something not understood, and the bot asks about it.
 */
export function afterLastWords(instructions: string): string {
  return `${instructions}

# You already said goodbye

The caller said something after it. If they said goodbye or thanked you too, or it is not clear what they said, call end_call now, without a word. Only if they clearly ask for something else, answer it.`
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
