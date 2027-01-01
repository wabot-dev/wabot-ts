import type { ISimulatedToolCall } from '@/feature/tool/ToolSimulations'
import type { IBehaviorTestFailure, IBehaviorTestLine } from './BehaviorTest'
import { expectedCalls, IBehaviorCase } from './behaviorTests'

/**
 * What the tools did against what the case says. A call that must happen counts
 * if the tool ran, so not with arguments that it refused. One that must not
 * happen, also if it was only tried.
 */
export function checkCalls(
  kase: IBehaviorCase,
  ran: ISimulatedToolCall[],
  lines: IBehaviorTestLine[],
): IBehaviorTestFailure[] {
  const failures: IBehaviorTestFailure[] = []
  const tried = new Set([
    ...lines.flatMap((line) => (line.who === 'tool' ? [line.tool] : [])),
    ...ran.map(({ tool }) => tool),
  ])
  for (const tool of kase.neverCalls ?? []) {
    if (tried.has(tool)) failures.push({ check: 'neverCalls', tool, reason: `It used ${tool}` })
  }
  for (const { tool, with: expected } of expectedCalls(kase)) {
    const calls = ran.filter((call) => call.tool === tool)
    if (calls.some(({ args }) => includes(args, toJson(expected ?? {})))) continue
    const reason = !calls.length
      ? `It did not use ${tool}`
      : `It used ${tool} with ${calls.map(({ args }) => JSON.stringify(args)).join(', ')} ` +
        `and not with ${JSON.stringify(expected)}`
    failures.push({ check: 'calls', tool, reason })
  }
  return failures
}

/** Whether a value has all that is expected of it, whatever else it has. */
function includes(value: unknown, expected: unknown): boolean {
  if (typeof expected !== 'object' || expected === null) return value === expected
  if (typeof value !== 'object' || value === null) return false
  if (Array.isArray(expected) && (!Array.isArray(value) || value.length !== expected.length)) {
    return false
  }
  return Object.entries(expected).every(([name, item]) => includes((value as any)[name], item))
}

/** As the arguments are kept: a date is its text. */
function toJson(value: object): unknown {
  return JSON.parse(JSON.stringify(value))
}
