import { IConstructor } from '@/core/generics'
import { Logger } from '@/core/logger'
import { IToolSchema } from './IToolSchema'

const logger = new Logger('wabot:tools')

/** Unknown names warned about already. Bounded: the names come from stored records. */
const warned = new Set<string>()
const MAX_WARNED = 1000

/** What a mindset or an agent with optional tools implements. */
interface IToolChooser {
  enabledTools?(): string[] | Promise<string[]>
}

/**
 * Refuse a mindset or agent whose optional tools could not be told apart from
 * the ones that are always on. Both mistakes would otherwise be silent: tools
 * that never turn on, or tools that a user believes are off.
 */
export function checkOptionalTools(
  owner: object,
  tools: IConstructor<any>[],
  optional: { tools?: IConstructor<any>[]; count: number; inBehavior?: boolean },
): void {
  const { name } = owner.constructor
  const chooses = typeof (owner as IToolChooser).enabledTools === 'function'
  if (optional.inBehavior && chooses) {
    throw new Error(
      `${name} has a behavior and enabledTools(): each version of the behavior says which are on`,
    )
  }
  if (optional.count > 0 && !chooses && !optional.inBehavior) {
    throw new Error(
      `${name} has optional tools but no enabledTools(): return in it the names of those that are on`,
    )
  }
  if (optional.count === 0 && chooses) {
    throw new Error(
      `${name} has enabledTools() but no optionalTools: what is in \`tools\` is always on`,
    )
  }
  const both = optional.tools?.find((ctor) => tools.includes(ctor))
  if (both) throw new Error(`${name}: ${both.name} is in \`tools\` and in \`optionalTools\``)
}

/**
 * The names of the optional tools that are off. A stored record can outlive a
 * tool, so an enabled name that does not exist is ignored, with one warning.
 */
export function toolsTurnedOff(
  owner: object,
  tools: { all: IToolSchema[]; optional: Set<string> },
  enabled: string[] | null | undefined,
): Set<string> {
  const on = new Set(enabled ?? [])
  const known = new Set(tools.all.map((tool) => tool.name))
  for (const name of on) {
    const key = `${owner.constructor.name}:${name}`
    if (known.has(name) || warned.has(key) || warned.size >= MAX_WARNED) continue
    warned.add(key)
    logger.warn(
      `${owner.constructor.name}: enabledTools() returned '${name}', which it does not offer. Ignored`,
    )
  }
  return new Set([...tools.optional].filter((name) => !on.has(name)))
}
