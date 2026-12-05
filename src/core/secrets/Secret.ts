const HIDDEN = '[secret]'

/**
 * A value that must never be printed: a password, an API key, a token. Logs,
 * JSON (audit, responses, entity data) and `console.log` show `[secret]`;
 * only `reveal()` gives the value, at the one place that uses it.
 *
 * ```typescript
 * const password = await secrets.open(sender.sealedPassword)
 * await smtp.login(sender.user, password.reveal())
 * logger.info('connected', { password }) // password: "[secret]"
 * ```
 */
export class Secret {
  readonly #value: string

  constructor(value: string) {
    if (typeof value !== 'string') throw new TypeError('A Secret holds a string')
    this.#value = value
  }

  /** The value itself. Use it where it is needed, and never log or return it. */
  reveal(): string {
    return this.#value
  }

  /** Compare without revealing, in constant time over the value's length. */
  equals(other: Secret | string): boolean {
    const a = this.#value
    const b = other instanceof Secret ? other.#value : other
    if (a.length !== b.length) return false
    let diff = 0
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
    return diff === 0
  }

  toString(): string {
    return HIDDEN
  }

  toJSON(): string {
    return HIDDEN
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `Secret(${HIDDEN})`
  }

  /** `${secret}` and `'x' + secret` give `[secret]` too. */
  [Symbol.toPrimitive](): string {
    return HIDDEN
  }
}
