/** An event of the Realtime API, or `{}` if it is not one. */
export function parseRealtimeEvent(raw: string): {
  type?: string
  error?: { type?: string; code?: string; message?: string }
} {
  try {
    return JSON.parse(raw) ?? {}
  } catch {
    return {}
  }
}

/** The error of an `error` event, with the `code` and the `type` that OpenAI gives. */
export function realtimeEventError(
  prefix: string,
  error: { type?: string; code?: string; message?: string } | undefined,
): Error {
  return Object.assign(new Error(`${prefix}: ${error?.message ?? 'no reason given'}`), {
    code: error?.code ?? undefined,
    type: error?.type ?? undefined,
  })
}
