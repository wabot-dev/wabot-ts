import type { ISimulatedTools } from '@/feature/tool'

const DEFAULT_TURNS = 8
const MAX_TURNS = 30
export const MAX_REPEAT = 10

/** A tool that must run. */
export interface IExpectedCall {
  tool: string
  /** Arguments that it must get. What is not said here may be anything. */
  with?: Record<string, any>
}

/** A made-up call: a model plays who calls, the bot answers, and then it is checked. */
export interface IBehaviorCase {
  name: string
  /** Who calls and what they want, said to who plays them: "You are Ana, and you want…". */
  caller: string
  /** What must have happened, for a model to judge. */
  expect?: string
  /** Tools that must run. The case is skipped if one of them is off. */
  calls?: (string | IExpectedCall)[]
  /** Tools that must not even be tried. */
  neverCalls?: string[]
  /** Try it several times, and pass only if all of them do: a model does not always answer the same. */
  repeat?: number
}

export interface IBehaviorTestsConfig {
  /** What every version must pass. Users see them, and cannot remove them. */
  cases: IBehaviorCase[]
  /**
   * What answers in the place of each `@tools` class, since no real tool runs in
   * a test. With a class instead of an object, each conversation has its own.
   */
  simulate?: ISimulatedTools[]
  /** Let users add cases of their own, up to `max`. Without it, they cannot. */
  userCases?: { max: number }
  /** How many times the caller speaks before the call is cut (8). */
  turns?: number
}

export interface IBehaviorTests extends IBehaviorTestsConfig {
  simulate: ISimulatedTools[]
  userCases: { max: number }
  turns: number
}

/** What a behavior must pass before it answers anybody. See `@mindset({ behavior })`. */
export function behaviorTests(config: IBehaviorTestsConfig): IBehaviorTests {
  const { cases, simulate = [], userCases = { max: 0 }, turns = DEFAULT_TURNS } = config
  if (cases.length === 0) throw new Error('behaviorTests: give at least one case')
  if (!Number.isInteger(turns) || turns < 1 || turns > MAX_TURNS) {
    throw new Error(`behaviorTests: turns must be between 1 and ${MAX_TURNS}`)
  }
  const problem = problemOf(cases)
  if (problem) throw new Error(`behaviorTests: ${problem}`)
  return { cases, simulate, userCases, turns }
}

/** Why these cases cannot be used together, if so. */
export function problemOf(cases: IBehaviorCase[]): string | undefined {
  const names = new Set<string>()
  for (const { name, expect, calls = [], neverCalls = [], repeat = 1 } of cases) {
    if (names.has(name)) return `there are two cases called '${name}'`
    names.add(name)
    if (!expect && calls.length + neverCalls.length === 0) {
      return `'${name}' checks nothing: say expect, calls or neverCalls`
    }
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > MAX_REPEAT) {
      return `'${name}': repeat must be between 1 and ${MAX_REPEAT}`
    }
  }
  return undefined
}

/** The tools that must run for a case to pass. */
export function expectedCalls({ calls = [] }: IBehaviorCase): IExpectedCall[] {
  return calls.map((call) => (typeof call === 'string' ? { tool: call } : call))
}
