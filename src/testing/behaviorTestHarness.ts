// Registers the in-memory queries of BehaviorRepository.
import '@/addon/behavior'
import { InMemoryLocker } from '@/addon/lock'
import { IConstructor } from '@/core/generics'
import { container, Container } from '@/core/injection'
import {
  Behavior,
  BehaviorMetadataStore,
  BehaviorRepository,
  Behaviors,
  BehaviorTest,
  BehaviorTestRepository,
  BehaviorVersionRepository,
  IBehaviorConversation,
  ISaveBehaviorReq,
} from '@/feature/behavior'
import { ToolCatalog } from '@/feature/agent'
import { BehaviorLoader } from '@/feature/behavior/BehaviorLoader'
import { BehaviorTester } from '@/feature/behavior/BehaviorTester'
import { ChatAdapter, IChatAdapter } from '@/feature/chat-bot'
import { IMindset } from '@/feature/mindset'
import { RepositoryAdapterRegistry } from '@/feature/repository'
import { IRealtimeVoiceEngine, RealtimeVoiceEngine } from '@/feature/voice-call'

import { useMemoryRepositories } from './repositories'

export interface IBehaviorTestHarnessOptions {
  /** The `@mindset({ behavior })` class. */
  mindset: IConstructor<IMindset>
  /**
   * What answers the calls, such as `new OpenaiRealtimeVoiceEngine()`. With it
   * and `adapter`, the cases are tried with the real models. Without them no
   * model runs: every case passes, unless `fail()` says otherwise.
   */
  engine?: IRealtimeVoiceEngine
  /** What plays the caller and the judge, such as `new OpenaiChatAdapter()`. */
  adapter?: IChatAdapter
  /** Extra DI registrations: [token, instance]. */
  register?: [any, any][]
}

/** What to try. `metadata` is what the mindset reads with `CurrentBehavior`. */
export interface ITriedBehavior extends ISaveBehaviorReq {
  values: object
  metadata?: Record<string, string>
}

/**
 * The tests of a `@mindset({ behavior })`, out of the app:
 *
 * - With the real models, for your CI: a change in the fixed text of `describe()`
 *   is not noticed by the versions that users published.
 * - Without them, for the code of your page: `behaviors` is the real service.
 *
 * ```typescript
 * const harness = createBehaviorTestHarness({
 *   mindset: ReceptionMindset,
 *   engine: new OpenaiRealtimeVoiceEngine(),
 *   adapter: new OpenaiChatAdapter(),
 * })
 * await harness.assertPasses({ values: { name: 'Lola', ... }, tools: ['createAppointment'] })
 * ```
 */
export class BehaviorTestHarness {
  /** The real service. Give it to the app's code: `register: [[Behaviors, harness.behaviors]]`. */
  readonly behaviors: Behaviors
  private failing = new Map<string, string>()

  constructor(private options: IBehaviorTestHarnessOptions) {
    const { engine, adapter, register = [] } = options
    if (!engine !== !adapter) {
      throw new Error('createBehaviorTestHarness: give engine and adapter, or none of them')
    }
    if (!container.resolve(RepositoryAdapterRegistry).hasDefault()) useMemoryRepositories()

    const child = container.createChildContainer()
    child.register(Container, { useValue: child })
    if (engine) child.registerInstance(RealtimeVoiceEngine, engine as RealtimeVoiceEngine)
    if (adapter) child.registerInstance(ChatAdapter, adapter as ChatAdapter)
    const tests = container.resolve(BehaviorTestRepository)
    const tester = engine ? new BehaviorTester(tests) : new ScriptedTester(tests, this.failing)
    tester.baseContainer = child
    tester.register = register

    this.behaviors = new Behaviors(
      container.resolve(BehaviorRepository),
      container.resolve(BehaviorVersionRepository),
      tests,
      container.resolve(BehaviorMetadataStore),
      container.resolve(BehaviorLoader),
      tester,
      child.resolve(ToolCatalog),
      new InMemoryLocker(),
    )
  }

  /** Without models: this case does not pass any more. */
  fail(caseName: string, reason = 'It did not do what was expected'): void {
    if (this.options.engine) throw new Error('fail() is for a harness without models')
    this.failing.set(caseName, reason)
  }

  /** Try a behavior against all the cases, until they end. */
  async test({ metadata, ...given }: ITriedBehavior): Promise<BehaviorTest> {
    const { id } = await this.behaviors.create({ of: this.options.mindset, metadata, ...given })
    return this.behaviors.testNow(id, 1)
  }

  /** The same, and throw with the conversations that went wrong. */
  async assertPasses(tried: ITriedBehavior): Promise<BehaviorTest> {
    const test = await this.test(tried)
    if (test.status !== 'passed') throw new Error(reportOf(test))
    return test
  }

  /** One already tested and published, for a channel to answer with it. */
  async publish({ metadata, ...given }: ITriedBehavior): Promise<Behavior> {
    const { id } = await this.behaviors.create({ of: this.options.mindset, metadata, ...given })
    await this.behaviors.testNow(id, 1)
    return this.behaviors.publish(id, 1)
  }
}

/** Runs no model: every case passes, but the ones that must fail. */
class ScriptedTester extends BehaviorTester {
  constructor(
    repository: BehaviorTestRepository,
    private failing: Map<string, string>,
  ) {
    super(repository)
  }

  protected override async converse(_: unknown, { name }: { name: string }) {
    const reason = this.failing.get(name)
    const conversation: IBehaviorConversation = {
      status: reason === undefined ? 'passed' : 'failed',
      lines: [],
      failures: reason === undefined ? [] : [{ check: 'expect', reason }],
    }
    return conversation
  }
}

function reportOf(test: BehaviorTest): string {
  const bad = test.cases.filter(({ status }) => status === 'failed' || status === 'error')
  const cases = bad.map(({ name, status, conversations }) => {
    const tries = conversations
      .filter((conversation) => conversation.status !== 'passed')
      .map(({ error, failures, lines }) => {
        const why = [error, ...failures.map(({ reason }) => reason)].filter(Boolean)
        const said = lines.map((line) =>
          line.who === 'tool'
            ? `    [${line.tool} ${line.args} -> ${line.result}]`
            : `    ${line.who}: ${line.text}`,
        )
        return [...why.map((reason) => `  ${reason}`), ...said].join('\n')
      })
    return `${name}: ${status}\n${tries.join('\n\n')}`
  })
  return [`The behavior did not pass its tests (${test.status})`, test.error, ...cases]
    .filter(Boolean)
    .join('\n\n')
}

export function createBehaviorTestHarness(
  options: IBehaviorTestHarnessOptions,
): BehaviorTestHarness {
  return new BehaviorTestHarness(options)
}
