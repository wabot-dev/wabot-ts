const EXPRESSION = /\{([^}]*)\}/g
const VAR_NAME = /^[A-Za-z0-9_]+$/

/**
 * Matcher for the RFC 6570 subset resource templates use: `{var}` (simple
 * expansion, one path segment) and `{+var}` (reserved expansion, may span
 * `/`). Other operators are refused when the template is compiled.
 */
export class UriTemplate {
  readonly variables: string[] = []
  private readonly pattern: RegExp
  private readonly reserved: boolean[] = []

  constructor(readonly template: string) {
    let source = '^'
    let last = 0
    for (const match of template.matchAll(EXPRESSION)) {
      source += escapeRegExp(template.slice(last, match.index))
      const expression = match[1]
      const reserved = expression.startsWith('+')
      const name = reserved ? expression.slice(1) : expression
      if (!VAR_NAME.test(name)) {
        throw new Error(
          `Unsupported URI template expression '{${expression}}' in '${template}': use {name} or {+name}`,
        )
      }
      if (this.variables.includes(name)) {
        throw new Error(`URI template '${template}' repeats the variable '${name}'`)
      }
      this.variables.push(name)
      this.reserved.push(reserved)
      source += reserved ? '(.+?)' : '([^/?#]+)'
      last = match.index! + match[0].length
    }
    source += escapeRegExp(template.slice(last)) + '$'
    this.pattern = new RegExp(source)
  }

  /**
   * Build a URI from variable values: `{var}` is percent-encoded as one
   * segment, `{+var}` keeps reserved characters such as `/`.
   */
  expand(values: Record<string, unknown>): string {
    return this.template.replace(EXPRESSION, (_match, expression: string) => {
      const reserved = expression.startsWith('+')
      const name = reserved ? expression.slice(1) : expression
      const value = values[name]
      if (value === undefined || value === null || value === '') {
        throw new Error(`URI template '${this.template}' needs a value for '${name}'`)
      }
      return reserved ? encodeURI(String(value)) : encodeURIComponent(String(value))
    })
  }

  /** The variables of `uri`, or undefined when it does not match. */
  match(uri: string): Record<string, string> | undefined {
    const match = this.pattern.exec(uri)
    if (!match) return undefined
    const values: Record<string, string> = {}
    try {
      this.variables.forEach((name, index) => {
        const raw = match[index + 1]
        values[name] = this.reserved[index] ? decodeURI(raw) : decodeURIComponent(raw)
      })
    } catch {
      return undefined
    }
    return values
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
