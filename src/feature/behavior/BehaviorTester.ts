import { container as rootContainer, type DependencyContainer, singleton } from '@/core/injection'
import { CustomError } from '@/core/error'
import { Logger } from '@/core/logger'
import {
  ChatAdapter,
  type IChatAdapter,
  type IChatItem,
  type ILanguageModelUsage,
} from '@/feature/chat-bot'
import { LlmJudge } from '@/feature/chat-bot/LlmJudge'
import type { IMindsetModelRef, MindsetOperator } from '@/feature/mindset'
import { ToolSimulations } from '@/feature/tool/ToolSimulations'
import {
  type IRealtimeVoiceEngine,
  type IRealtimeVoiceEngineSession,
  RealtimeVoiceEngine,
} from '@/feature/voice-call'
import { withCallTools } from '@/feature/voice-call/RealtimeVoiceSession'
import type { IBehaviorMetadata } from './BehaviorMetadataStore'
import { BehaviorTestRepository } from './BehaviorRepository'
import {
  type BehaviorTest,
  type BehaviorTestOutcome,
  type IBehaviorCaseResult,
  type IBehaviorConversation,
  type IBehaviorTestLine,
  INTERRUPTED,
} from './BehaviorTest'
import { expectedCalls, type IBehaviorCase } from './behaviorTests'
import { checkCalls } from './checkCalls'
import type { CurrentBehavior } from './CurrentBehavior'
import { functionsOf, type ITrial, openTrial } from './openTrial'
import { SimulatedCaller } from './SimulatedCaller'
import { TextCall, toError } from './TextCall'

/** At once. More would meet the limits of a new account of a provider. */
const CONVERSATIONS_AT_ONCE = 3
const CONVERSATION_TIMEOUT_MS = 5 * 60 * 1000

const NOTHING_TRIED = 'Every case expects a tool that is off, so nothing was tried'

const logger = new Logger('wabot:behavior')

/** A test to run: which behavior, and with which cases. */
export interface IBehaviorTestPlan {
  test: BehaviorTest
  metadata: IBehaviorMetadata
  behavior: CurrentBehavior<object>
  /** The ones of the app and then those of the user, as in `test.cases`. */
  cases: IBehaviorCase[]
}

/**
 * Tries a behavior: for each case a model plays who calls, and the model that
 * answers the calls answers by text, with the same prompt and tools.
 *
 * @internal
 */
@singleton()
export class BehaviorTester {
  /** The container that the one of each conversation derives from. */
  baseContainer: DependencyContainer = rootContainer
  /** What each of them has besides. */
  register: [any, any][] = []

  private running = new Map<AbortController, Promise<void>>()

  constructor(private repository: BehaviorTestRepository) {}

  /** Never rejects: what goes wrong is in the test. */
  run(plan: IBehaviorTestPlan): Promise<void> {
    const stop = new AbortController()
    const done = this.runAll(plan, stop.signal)
      .catch((error) => logger.error(`Could not keep the test ${plan.test.id}:`, error))
      .finally(() => this.running.delete(stop))
    this.running.set(stop, done)
    return done
  }

  /** The app is shutting down: leave written that they did not finish. */
  async stop(): Promise<void> {
    const running = [...this.running]
    for (const [stop] of running) stop.abort()
    await Promise.all(running.map(([, done]) => done))
  }

  private async runAll(plan: IBehaviorTestPlan, stopped: AbortSignal): Promise<void> {
    const { test, metadata, behavior, cases } = plan
    const usage = new Map<string, ILanguageModelUsage>()
    const results = test.cases
    try {
      const { bot } = await openTrial(this.baseContainer, metadata, behavior, this.register)
      await assertModels(metadata, bot)
      const offered = new Set((await bot.offeredTools()).map(({ name }) => name))
      assertSimulated(metadata, this.baseContainer, offered)

      const pending: (() => Promise<void>)[] = []
      cases.forEach((kase, index) => {
        const result = results[index]
        const off = expectedCalls(kase).find(({ tool }) => !offered.has(tool))
        if (off) {
          Object.assign(result, { status: 'skipped', toolOff: off.tool })
          return
        }
        for (let time = 0; time < (kase.repeat ?? 1); time++) {
          pending.push(async () => {
            const conversation = await this.converse(plan, kase, usage, stopped)
            if (stopped.aborted) return
            result.conversations.push(conversation)
            if (result.conversations.length === (kase.repeat ?? 1)) {
              result.status = worst(result.conversations)
            }
          })
        }
      })
      await inParallel(CONVERSATIONS_AT_ONCE, pending, stopped, () => this.save(plan, usage))
    } catch (error) {
      test.finish('error', reasonOf(error))
      return this.save(plan, usage)
    }
    const tried = results.filter(({ status }) => status !== 'skipped')
    if (stopped.aborted) test.finish('error', INTERRUPTED)
    else if (tried.length === 0) test.finish('error', NOTHING_TRIED)
    else test.finish(worst(tried))
    return this.save(plan, usage)
  }

  private saving: Promise<void> = Promise.resolve()

  /** One after the other: they write the same record. */
  private save({ test }: IBehaviorTestPlan, usage: Map<string, ILanguageModelUsage>) {
    test.progress({ usage: [...usage.values()] })
    this.saving = this.saving.catch(() => {}).then(() => this.repository.update(test))
    return this.saving
  }

  protected async converse(
    { metadata, behavior }: IBehaviorTestPlan,
    kase: IBehaviorCase,
    usage: Map<string, ILanguageModelUsage>,
    stopped: AbortSignal,
  ): Promise<IBehaviorConversation> {
    const lines: IBehaviorTestLine[] = []
    let session: IRealtimeVoiceEngineSession | undefined
    let call: TextCall | undefined
    const halt = new AbortController()
    const end = (why: string) => {
      halt.abort(new Error(why))
      call?.fail(halt.signal.reason)
    }
    const late = setTimeout(() => end('The conversation lasted too long'), CONVERSATION_TIMEOUT_MS)
    const stop = () => end(INTERRUPTED)
    stopped.addEventListener('abort', stop)
    try {
      const count = (used: ILanguageModelUsage) => addUsage(usage, used)
      const adapter = until(halt.signal, counted(this.adapter(), count))
      const trial = await openTrial(this.baseContainer, metadata, behavior, [
        ...this.register,
        [ChatAdapter, adapter], // for the agents that it asks
      ])
      const models = await trial.bot.resolveModels('llm')
      const instructions = await trial.bot.systemPrompt()
      session = await this.openSession(trial, instructions, count)
      call = new TextCall(session, instructions, lines, this.toolCaller(trial, metadata))
      const caller = new SimulatedCaller(adapter, models, kase.caller)

      let endedBy: IBehaviorConversation['endedBy'] = 'limit'
      for (let turn = 0; turn < metadata.tests.turns; turn++) {
        const { text, hangsUp } = await caller.next(lines)
        if (turn === 0 && !text) throw new Error('The model that plays the caller said nothing')
        if (text) await call.say(text)
        if (call.ended || hangsUp) {
          endedBy = call.ended ? 'bot' : 'caller'
          break
        }
      }

      const { missing } = trial.simulations
      if (missing.size > 0) throw new NotSimulatedError([...missing])
      const failures = checkCalls(kase, trial.simulations.calls, lines)
      if (failures.length === 0 && kase.expect) {
        const { pass, reasoning } = await judge(adapter, models, kase.expect, lines)
        if (!pass) failures.push({ check: 'expect', reason: reasoning })
      }
      return { status: failures.length ? 'failed' : 'passed', lines, endedBy, failures }
    } catch (error) {
      if (!stopped.aborted) logger.warn(`The case '${kase.name}' could not be tried:`, error)
      return { status: 'error', lines, failures: [], error: reasonOf(error) }
    } finally {
      clearTimeout(late)
      stopped.removeEventListener('abort', stop)
      session?.close()
    }
  }

  private async openSession(
    { bot }: ITrial,
    instructions: string,
    count: (usage: ILanguageModelUsage) => void,
  ): Promise<IRealtimeVoiceEngineSession> {
    // Only the first: another one would answer for a model that nobody tested.
    const [{ provider, model, keyId }] = await bot.resolveModels('realtime')
    const session = await this.engine().open({
      provider,
      model,
      keyId,
      instructions,
      tools: withCallTools(await bot.offeredTools(), true),
      audioFormat: 'g711_ulaw',
      output: 'text',
    })
    session.onUsage?.(count)
    return session
  }

  private toolCaller({ bot, simulations }: ITrial, metadata: IBehaviorMetadata) {
    const simulated = new Set(functionsOf(metadata, this.baseContainer).map(({ name }) => name))
    return async (name: string, args: string) => {
      const result = await bot.callFunction(name, args)
      // An agent answers by itself, with its own tools simulated.
      if (!simulated.has(name)) simulations.calls.push({ tool: name, args: parsed(args) })
      return result
    }
  }

  private engine(): IRealtimeVoiceEngine {
    if (this.baseContainer.isRegistered(RealtimeVoiceEngine, true)) {
      return this.baseContainer.resolve(RealtimeVoiceEngine)
    }
    throw new Error('There is no realtime voice engine: set OPENAI_API_KEY, or use userKeys')
  }

  private adapter(): IChatAdapter {
    if (this.baseContainer.isRegistered(ChatAdapter, true)) {
      return this.baseContainer.resolve(ChatAdapter)
    }
    throw new Error('There is no chat adapter for the caller and the judge of the tests')
  }
}

async function assertModels({ mindset }: IBehaviorMetadata, bot: MindsetOperator): Promise<void> {
  const uses = { realtime: 'the model that answers the calls', llm: 'the caller and the judge' }
  for (const [kind, use] of Object.entries(uses) as [keyof typeof uses, string][]) {
    if ((await bot.resolveModels(kind)).length > 0) continue
    throw new Error(`${mindset.name} has no '${kind}' in models(): its tests need it for ${use}`)
  }
}

/** Better before spending a token than when the model happens to use one. */
function assertSimulated(
  metadata: IBehaviorMetadata,
  container: DependencyContainer,
  offered: Set<string>,
): void {
  const missing = notSimulated(metadata, container).filter(({ name }) => offered.has(name))
  if (missing.length === 0) return
  throw new NotSimulatedError(missing.map(({ owner, name }) => `${owner.name}.${name}`))
}

/** The functions of a mindset that nobody answers for in its tests. */
export function notSimulated(metadata: IBehaviorMetadata, container: DependencyContainer) {
  const { simulate } = metadata.tests
  return functionsOf(metadata, container).filter(
    ({ owner, name }) => !ToolSimulations.answers(simulate, owner, name),
  )
}

class NotSimulatedError extends Error {
  constructor(tools: string[]) {
    super(
      `No real tool runs in a test, and nothing answers for ${tools.join(', ')}: ` +
        'add it to simulate, in behaviorTests',
    )
  }
}

async function judge(
  adapter: IChatAdapter,
  models: IMindsetModelRef[],
  criteria: string,
  lines: IBehaviorTestLine[],
) {
  const llmJudge = new LlmJudge({ adapter, models })
  const asked = { criteria, transcript: lines.map(toItem) }
  // Now and then a model answers without the verdict.
  return llmJudge.evaluate(asked).catch(() => llmJudge.evaluate(asked))
}

function toItem(line: IBehaviorTestLine): IChatItem {
  if (line.who === 'tool') {
    const { tool: name, args, result } = line
    return { type: 'functionCall', functionCall: { id: name, name, arguments: args, result } }
  }
  return line.who === 'bot'
    ? { type: 'botMessage', botMessage: { text: line.text } }
    : { type: 'humanMessage', humanMessage: { text: line.text } }
}

/** The adapter, telling the tokens of each request. */
function counted(adapter: IChatAdapter, count: (usage: ILanguageModelUsage) => void): IChatAdapter {
  return {
    nextItems: async (req) => {
      const res = await adapter.nextItems(req)
      count(res.usage)
      return res
    },
  }
}

/** The adapter, without waiting for an answer once the signal is aborted. */
function until(signal: AbortSignal, adapter: IChatAdapter): IChatAdapter {
  return {
    nextItems: async (req) => {
      signal.throwIfAborted()
      let stop = () => {}
      const aborted = new Promise<never>((_, reject) => (stop = () => reject(signal.reason)))
      signal.addEventListener('abort', stop)
      try {
        return await Promise.race([adapter.nextItems(req), aborted])
      } finally {
        signal.removeEventListener('abort', stop)
      }
    },
  }
}

function addUsage(total: Map<string, ILanguageModelUsage>, used: ILanguageModelUsage): void {
  const { provider, model } = used
  const key = `${provider}/${model}`
  const sum = total.get(key) ?? { provider, model, inputTokens: 0, outputTokens: 0 }
  sum.inputTokens += used.inputTokens
  sum.outputTokens += used.outputTokens
  if (used.cacheReadTokens) {
    sum.cacheReadTokens = (sum.cacheReadTokens ?? 0) + used.cacheReadTokens
  }
  total.set(key, sum)
}

/** What failed is known; what could not be tried may be fine. */
function worst(results: { status: string }[]): BehaviorTestOutcome {
  if (results.some(({ status }) => status === 'failed')) return 'failed'
  return results.some(({ status }) => status !== 'passed') ? 'error' : 'passed'
}

async function inParallel(
  limit: number,
  tasks: (() => Promise<void>)[],
  stopped: AbortSignal,
  afterEach: () => Promise<void>,
): Promise<void> {
  const queue = [...tasks]
  const work = async () => {
    for (let task = queue.shift(); task && !stopped.aborted; task = queue.shift()) {
      await task()
      if (!stopped.aborted) await afterEach()
    }
  }
  await Promise.all(Array.from({ length: limit }, work))
}

/** Why something failed, for the user of the app to read. */
export function reasonOf(error: unknown): string {
  if (error instanceof CustomError && error.humanMessage) return error.humanMessage
  return toError(error).message.slice(0, 500)
}

function parsed(args: string): Record<string, unknown> {
  try {
    return JSON.parse(args)
  } catch {
    return {}
  }
}

export function newCaseResults(app: IBehaviorCase[], user: IBehaviorCase[]): IBehaviorCaseResult[] {
  const from = (cases: IBehaviorCase[], from: IBehaviorCaseResult['from']) =>
    cases.map(({ name }): IBehaviorCaseResult => ({
      name,
      from,
      status: 'running',
      conversations: [],
    }))
  return [...from(app, 'app'), ...from(user, 'user')]
}
