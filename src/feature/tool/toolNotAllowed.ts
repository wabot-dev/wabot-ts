import type { IToolInvocation } from './ToolInvoker'

/** The outcome of a call to a tool that exists but is not available here. */
export function toolNotAllowed(name: string): IToolInvocation {
  const message = `Function '${name}' is not available in this context. Do not call it again.`
  return {
    isError: true,
    text: JSON.stringify({ error: 'TOOL_NOT_ALLOWED', message }),
    error: { code: 'TOOL_NOT_ALLOWED', message },
  }
}
