/**
 * Thrown inside a tool to stop it and hand control back to whoever runs it
 * — not a failure. The invoker lets it through untouched instead of turning
 * it into a tool error (e.g. an MCP tool that needs the user's input first).
 */
export class ToolInterrupt extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolInterrupt'
  }
}
