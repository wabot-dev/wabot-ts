import { type IConstructor } from '@/core/generics'
import { type Container } from '@/core/injection'

/**
 * A `@tools` class and what answers in its place: an object with the same
 * methods, or a class to make a new one for each conversation.
 */
export type ISimulatedTools = [IConstructor<any>, object]

/** A tool that ran, with its arguments as JSON. */
export interface ISimulatedToolCall {
  tool: string
  args: Record<string, unknown>
}

/**
 * While there is one in the container, no real tool is made nor run, not even
 * those of the agents that a mindset asks: what was given for each class
 * answers, and a tool without it fails.
 *
 * @internal
 */
export class ToolSimulations {
  /** What ran, in order. */
  readonly calls: ISimulatedToolCall[] = []
  /** The tools that were called and have nobody to answer: `HoursTools.getHours`. */
  readonly missing = new Set<string>()
  private made = new Map<Function, object>()

  constructor(private simulated: ISimulatedTools[]) {}

  static answers(simulated: ISimulatedTools[], owner: Function, name: string): boolean {
    const given = simulated.find(([ctor]) => ctor === owner)?.[1] as any
    const methods = typeof given === 'function' ? given.prototype : given
    return typeof methods?.[name] === 'function'
  }

  async run(
    container: Container,
    owner: IConstructor<any>,
    name: string,
    args: unknown,
  ): Promise<unknown> {
    if (!ToolSimulations.answers(this.simulated, owner, name)) {
      const tool = `${owner.name}.${name}`
      this.missing.add(tool)
      throw new Error(`${tool} has no simulation, and the real one does not run in a test`)
    }
    this.calls.push({ tool: name, args: JSON.parse(JSON.stringify(args ?? {})) })
    return this.instanceOf(container, owner)[name](args)
  }

  private instanceOf(container: Container, owner: Function): any {
    let instance = this.made.get(owner)
    if (!instance) {
      const given = this.simulated.find(([ctor]) => ctor === owner)![1]
      instance = typeof given === 'function' ? container.resolve<object>(given as any) : given
      this.made.set(owner, instance)
    }
    return instance
  }
}
