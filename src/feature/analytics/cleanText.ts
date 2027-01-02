/**
 * Text from outside, ready to store: no control characters (Postgres refuses a
 * null inside JSON, and it would take the whole batch with it) nor broken emoji.
 */
export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()
  return whole(text.slice(0, max)).trim() || undefined
}

/** The same for data of the app, whatever its shape; `undefined` if it is not JSON. */
export function cleanData<T>(value: T): T | undefined {
  try {
    const json = JSON.stringify(value, (_key, inner) =>
      typeof inner === 'string' ? whole(inner.replaceAll('\u0000', '')) : inner,
    )
    return json === undefined ? undefined : (JSON.parse(json) as T)
  } catch {
    return undefined
  }
}

/** Half of a surrogate pair is not valid text. */
function whole(text: string): string {
  return text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
}
