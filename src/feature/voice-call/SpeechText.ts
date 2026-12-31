/** A part shorter than this waits for more: on its own it sounds cut off. */
const MIN_LENGTH = 20
/** Longer than this is said without waiting for the end of the sentence. */
const MAX_LENGTH = 200

/** The end of a sentence: its mark, whatever closes after it, and a space. */
const SENTENCE_END = /[.!?…。！？]+["'”’»)\]]*\s|\n/g

/**
 * Cuts what a model writes, as it arrives, into the parts that a voice says one
 * after the other: whole sentences, for the voice to know how to say them.
 */
export class SpeechText {
  private pending = ''

  /** Add what arrived. Returns the parts that are complete. */
  push(delta: string): string[] {
    this.pending = withoutTokens(this.pending + delta)
    const parts: string[] = []
    for (let end = this.nextEnd(); end > 0; end = this.nextEnd()) {
      parts.push(this.pending.slice(0, end))
      this.pending = this.pending.slice(end)
    }
    return parts.map(speakable).filter(Boolean)
  }

  /** The answer is over. Returns what was left. */
  flush(): string[] {
    const rest = speakable(this.pending.replace(/<\|.*$/s, ''))
    this.pending = ''
    return rest ? [rest] : []
  }

  /** Nobody will hear it. */
  reset(): void {
    this.pending = ''
  }

  /** Where the next part ends, or 0 if there is none yet. */
  private nextEnd(): number {
    // A control token may still be arriving: nothing is cut from there on.
    const token = this.pending.search(/<(\||$)/)
    const ready = token < 0 ? this.pending : this.pending.slice(0, token)
    for (const match of ready.matchAll(SENTENCE_END)) {
      const end = match.index + match[0].length
      if (ready.slice(0, end).trim().length >= MIN_LENGTH) return end
    }
    if (ready.length <= MAX_LENGTH) return 0
    const start = ready.slice(0, MAX_LENGTH)
    const pause = Math.max(
      start.lastIndexOf(', '),
      start.lastIndexOf('; '),
      start.lastIndexOf(': '),
    )
    return (pause >= MIN_LENGTH ? pause : start.lastIndexOf(' ')) + 1 || MAX_LENGTH
  }
}

/**
 * Some realtime models leak their control tokens (`<|audio_text|>`) when they
 * answer in text, and a voice would read them aloud.
 */
export function withoutTokens(text: string): string {
  return text.replace(/<\|[^<>]*?\|>/g, '')
}

/** Without the marks of a written text, which a voice may read aloud. Empty if nothing is left to say. */
function speakable(text: string): string {
  const clean = text
    .replace(/^\s*#+\s+/gm, '')
    .replace(/[*`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return /[\p{L}\p{N}]/u.test(clean) ? clean : ''
}
