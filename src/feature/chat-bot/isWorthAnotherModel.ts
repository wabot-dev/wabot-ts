import { isRetryableError, readStatus } from './isRetryableError'

/**
 * Whether to try the next model of the list: also when the provider refuses
 * this one (403) or does not have it (404), which says nothing of the others.
 * A key that does not work (401) does not work for the next one either.
 */
export function isWorthAnotherModel(err: unknown): boolean {
  if (isRetryableError(err)) return true
  const status = readStatus(err as object)
  return status === 403 || status === 404
}
