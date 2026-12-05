/**
 * A tool's result with a note for the model that reads it. Returned by
 * {@link withNote}.
 */
export class ToolNote<T> {
  constructor(
    readonly value: T,
    readonly note: string,
  ) {}
}

/**
 * Return `value` and tell the model something about it, in the tool's own
 * words: what the person already sees, what to do next. The value is the
 * result as always, checked against `@toolOptions({ returns })` when the tool
 * declares it, and an MCP client gets it as `structuredContent`; the note goes
 * after it, as its own text.
 *
 * ```typescript
 * return withNote(preview, 'The person already sees this preview: do not repeat it.')
 * ```
 */
export function withNote<T>(value: T, note: string): ToolNote<T> {
  return new ToolNote(value, note)
}
