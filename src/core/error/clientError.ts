import { errorToPlainObject } from './CustomError'

/** What a client gets back for an error thrown while handling its request. */
export interface IClientError {
  status: number
  error: { message: string; [field: string]: unknown }
}

const INTERNAL_ERROR = 'Internal error'

/**
 * The status and body a client gets for an error thrown while handling its
 * request. Same rule as the MCP server:
 *
 * - A 4xx (`httpCode` 400–499: bad input, not found, no permission) is the
 *   caller's problem: its message and fields (`code`, `humanMessage`, `info`)
 *   go out so the client can fix the request.
 * - Anything else is a bug or an outage. With `hideInternals` the client only
 *   learns that it failed, with the status a `CustomError` asked for and its
 *   `humanMessage`, the one field written to be shown; the message and the
 *   stack stay in the log.
 *
 * Without `hideInternals` everything goes out, stack included. Clients outside
 * the app (HTTP, socket) hide internals in production only, to debug from the
 * browser. The model that called a tool always does: what it reads is part of
 * how the app behaves, so it must not change with `NODE_ENV`.
 */
export function clientError(err: unknown, hideInternals: boolean): IClientError {
  if (!(err instanceof Error)) {
    if (hideInternals) return { status: 500, error: { message: INTERNAL_ERROR } }
    return { status: 500, error: { message: thrownMessage(err) } }
  }
  const {
    name: _name,
    message,
    stack,
    httpCode,
    cause: _cause,
    ...fields
  } = errorToPlainObject(err)
  const status = isErrorStatus(httpCode) ? httpCode : 500
  if (!hideInternals) return { status, error: { message, stack, ...fields } }
  if (status < 500) return { status, error: { message, ...fields } }
  const { humanMessage } = fields
  return {
    status,
    error: {
      message: INTERNAL_ERROR,
      ...(typeof humanMessage === 'string' && humanMessage ? { humanMessage } : {}),
    },
  }
}

/** `NODE_ENV=production`: HTTP and socket errors hide internals only then. */
export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production'
}

/** `throw 'boom'` or `throw { message }`: what a value that is not an Error says. */
function thrownMessage(err: unknown): string {
  if (typeof err === 'string' && err) return err
  const message = (err as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : 'Unknown error'
}

function isErrorStatus(code: unknown): code is number {
  return typeof code === 'number' && Number.isInteger(code) && code >= 400 && code <= 599
}
