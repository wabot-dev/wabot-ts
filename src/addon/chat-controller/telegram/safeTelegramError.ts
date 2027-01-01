import { BotError, GrammyError, HttpError } from 'grammy'

/**
 * An error of Telegram without what it carries: the token in the address, the
 * bot itself. Logged as it comes, all of it is written.
 */
export function safeTelegramError(error: unknown): unknown {
  const carries =
    error instanceof HttpError || error instanceof GrammyError || error instanceof BotError
  return carries ? new Error(error.message) : error
}
