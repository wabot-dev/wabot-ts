import { runDetached } from '@/core/async-scope'

/** What is being handled right now, see {@link drainChatControllers}. */
const turns = new Set<Promise<void>>()

export function trackTurn(turn: Promise<void>): Promise<void> {
  const done = () => turns.delete(turn)
  turns.add(turn)
  turn.then(done, done)
  return turn
}

/**
 * Handle what a webhook brought while its request is answered: a provider
 * delivers again what takes long to answer, and a bot may take longer. Nobody
 * will bring the delivery back once answered, so a shutdown waits for all of
 * it, also for what comes before the bot (downloading a file).
 *
 * The caller must catch the errors of the promise it returns.
 */
export function handleAfterAnswering(work: () => Promise<void>): Promise<void> {
  return trackTurn(runDetached(work))
}

/**
 * Wait for the messages being handled, so a shutdown does not leave someone
 * without an answer. Nothing else would bring them back: webhook channels tell
 * the provider that they have the message before the bot answers it. Has no
 * deadline of its own; the shutdown's applies.
 */
export async function drainChatControllers(): Promise<void> {
  while (turns.size > 0) {
    await Promise.allSettled(turns)
    // A delivery with several messages hands over the next one right after.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}
