import { CustomError } from '@/core/error'
import { IConstructor } from '@/core/generics'
import { runDetached } from '@/core/async-scope'
import { DescriptionMetadataStore } from '@/core/description'
import { container, singleton } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Logger } from '@/core/logger'
import { Secret } from '@/core/secrets'
import { modelInfo, validateModel } from '@/core/validation'
import { IToolOption, ToolCatalog } from '@/feature/agent'
import { IMindset } from '@/feature/mindset'
import { buildModelSchema, IToolParameterSchema } from '@/feature/tool'
import { Behavior } from './Behavior'
import {
  BEHAVIOR_CALL_LINKS,
  IBehaviorCallLinks,
  ITestCallLink,
  ITestCallOptions,
} from './BehaviorCallLinks'
import { BehaviorLoader } from './BehaviorLoader'
import { BehaviorMetadataStore, IBehaviorMetadata } from './BehaviorMetadataStore'
import {
  BehaviorRepository,
  BehaviorTestRepository,
  BehaviorVersionRepository,
} from './BehaviorRepository'
import { BehaviorTest } from './BehaviorTest'
import { BehaviorTester, IBehaviorTestPlan, newCaseResults, reasonOf } from './BehaviorTester'
import { expectedCalls, IBehaviorCase, problemOf } from './behaviorTests'
import { BehaviorUserCase } from './BehaviorUserCase'
import { BehaviorVersion } from './BehaviorVersion'
import { CurrentBehavior } from './CurrentBehavior'
import { openTrial, signatureOf } from './openTrial'

const logger = new Logger('wabot:behavior')

/** What to show to who changes a behavior. */
export interface IBehaviorForm {
  /** JSON Schema of the `values` to ask for. */
  schema: IToolParameterSchema & {
    properties: Record<string, IToolParameterSchema>
    required: string[]
  }
  /** What they may turn on. */
  tools: IToolOption[]
  /** The cases that every version must pass, and that they cannot remove. */
  cases: IBehaviorCase[]
  /** How many cases of their own they may add. */
  maxUserCases: number
}

export interface ISaveBehaviorReq {
  values?: object
  /** The names of the optional tools that are on. */
  tools?: string[]
  /** The cases that the user adds to the tests. */
  cases?: BehaviorUserCase[]
}

export interface ICreateBehaviorReq extends ISaveBehaviorReq {
  /** The `@mindset({ behavior })` class. */
  of: IConstructor<IMindset>
  values: object
  /** Links to the app's own data. Find the behaviors by it with `BehaviorRepository`. */
  metadata?: Record<string, string>
}

/** How a version is doing. */
export interface IBehaviorVersionStatus {
  version: BehaviorVersion
  /** It is the one that answers. */
  isPublished: boolean
  /** Its last test. */
  test?: BehaviorTest
  /**
   * It was never tested, or the app changed its cases, its model or its tools
   * since. If it is published it goes on answering.
   */
  needsTest: boolean
  /** Whether `publish` accepts it. */
  canPublish: boolean
  /**
   * Why it cannot be tested now: `models()` or the tools of the mindset fail,
   * for example because its user gave no key. For them to read.
   */
  problem?: string
}

/**
 * How users want a `@mindset({ behavior })` to behave. Each change is a version,
 * which answers nobody until it passes the tests of the app and of the user.
 *
 * It knows nothing about users: check that the person may do it, and that the
 * behavior is theirs (its `metadata`), before calling it.
 */
@singleton()
export class Behaviors {
  constructor(
    private repository: BehaviorRepository,
    private versionRepository: BehaviorVersionRepository,
    private testRepository: BehaviorTestRepository,
    private store: BehaviorMetadataStore,
    private loader: BehaviorLoader,
    private tester: BehaviorTester,
    private catalog: ToolCatalog,
    private locker: Locker,
  ) {}

  /** What can be written, turned on and tested. */
  form(of: IConstructor<IMindset>): IBehaviorForm {
    const { values, tests } = this.metadataOf(of)
    const { properties, required } = buildModelSchema(modelInfo(values), {
      descriptionStore: container.resolve(DescriptionMetadataStore),
    })
    return {
      schema: { type: 'object', properties, required, additionalProperties: false },
      tools: this.catalog.options(of),
      cases: tests.cases,
      maxUserCases: tests.userCases.max,
    }
  }

  /** The first version. Throws a 400 if something is not as the mindset asks. */
  async create({ of, metadata = {}, ...given }: ICreateBehaviorReq): Promise<Behavior> {
    const { name } = this.metadataOf(of)
    const { values, tools, cases } = given
    const content = await this.check(name, { values, tools: tools ?? [], cases: cases ?? [] })
    const behavior = new Behavior({ of: name, latestVersion: 1, metadata })
    await this.repository.create(behavior)
    try {
      await this.versionRepository.create(
        new BehaviorVersion({ behaviorId: behavior.id, version: 1, ...content }),
      )
    } catch (error) {
      // Without its version it could only be removed.
      await this.repository.delete(behavior).catch(() => {})
      throw error
    }
    return behavior
  }

  /**
   * Another version, with what changes from the last one: what is left out stays
   * as it was. Whoever answers now goes on, until this one is published.
   */
  save(id: string, changes: ISaveBehaviorReq): Promise<BehaviorVersion> {
    return this.withLock(id, async (behavior) => {
      // Not `latestVersion`: if the app stopped while it was saving, they differ.
      const [last] = (await this.versions(id)) as (BehaviorVersion | undefined)[]
      const content = await this.check(behavior.of, {
        values: changes.values ?? last?.values ?? {},
        tools: changes.tools ?? last?.tools ?? [],
        cases: changes.cases ?? (last?.cases as BehaviorUserCase[] | undefined) ?? [],
      })
      const version = (last?.version ?? 0) + 1
      const saved = new BehaviorVersion({ behaviorId: id, version, ...content })
      await this.versionRepository.create(saved)
      behavior.setLatestVersion(version)
      await this.repository.update(behavior)
      return saved
    })
  }

  /**
   * Try a version against all of its cases. It takes minutes, and goes on after
   * this resolves: read how it goes with `status`. Who pays is the key of
   * `realtime` and `llm` in `models()`.
   */
  async test(id: string, version: number): Promise<BehaviorTest> {
    const plan = await this.withLock(id, (behavior) => this.plan(behavior, version))
    void runDetached(() => this.tester.run(plan))
    return plan.test
  }

  /** @internal The same, until it ends. */
  async testNow(id: string, version: number): Promise<BehaviorTest> {
    const plan = await this.withLock(id, (behavior) => this.plan(behavior, version))
    await this.tester.run(plan)
    return plan.test
  }

  /**
   * Answer with this version from the next call on. Throws a 409 unless its last
   * test passed, with the cases, the model and the tools that the app has now.
   */
  publish(id: string, version: number): Promise<Behavior> {
    return this.withLock(id, async (behavior) => {
      const status = await this.statusOf(behavior, version)
      if (!status.canPublish) throw new BehaviorNotPassedError(status)
      return this.answerWith(behavior, status.version)
    })
  }

  /**
   * Go back at once to a version that was published before, without testing it
   * again: the way out when something goes wrong.
   */
  restore(id: string, version: number): Promise<Behavior> {
    return this.withLock(id, async (behavior) => {
      const old = await this.version(id, version)
      if (old.publishedAt) return this.answerWith(behavior, old)
      throw new CustomError({
        httpCode: 409,
        code: 'BEHAVIOR_NEVER_PUBLISHED',
        message: `The version ${version} was never published: test it and publish it`,
      })
    })
  }

  /**
   * A link to talk to a version from a page, published or not. The real tools do
   * not run: the ones of its tests answer.
   */
  async testCall(
    id: string,
    version: number,
    options: ITestCallOptions = {},
  ): Promise<ITestCallLink> {
    const behavior = await this.repository.findOrThrow(id)
    await this.version(id, version)
    if (!container.isRegistered(BEHAVIOR_CALL_LINKS)) {
      throw new Error('Behaviors.testCall needs a @webVoice in the controller of this mindset')
    }
    const { mindset } = this.store.require(behavior.of)
    return container.resolve<IBehaviorCallLinks>(BEHAVIOR_CALL_LINKS).createTest({
      ...options,
      mindset,
      behavior: { id, version },
      metadata: behavior.metadata,
    })
  }

  /** Whether a version is published, how its last test went and whether it can be published. */
  async status(id: string, version: number): Promise<IBehaviorVersionStatus> {
    return this.statusOf(await this.repository.findOrThrow(id), version)
  }

  async version(id: string, version: number): Promise<BehaviorVersion> {
    const found = await this.versionRepository.findOneByBehaviorIdAndVersion(id, version)
    if (found) return found
    throw new CustomError({
      httpCode: 404,
      code: 'BEHAVIOR_VERSION_NOT_FOUND',
      message: `The behavior ${id} has no version ${version}`,
    })
  }

  /** All of them, the last one first. */
  async versions(id: string): Promise<BehaviorVersion[]> {
    const versions = await this.versionRepository.findByBehaviorId(id)
    return versions.sort((a, b) => b.version - a.version)
  }

  /** Every time that a version was tested, the last one first. */
  tests(id: string, version: number): Promise<BehaviorTest[]> {
    return this.testRepository.findByBehaviorIdAndVersionOrderByCreatedAtDesc(id, version)
  }

  /** Other links to the app's data. It is no version: it applies from the next call on. */
  setMetadata(id: string, metadata: Record<string, string>): Promise<Behavior> {
    return this.withLock(id, async (behavior) => {
      behavior.setMetadata(metadata)
      await this.repository.update(behavior)
      return behavior
    })
  }

  /** Forget it, with its versions and tests. The channels that use it stop answering. */
  remove(id: string): Promise<void> {
    return this.withLock(id, async (behavior) => {
      await this.testRepository.deleteByBehaviorId(id)
      await this.versionRepository.deleteByBehaviorId(id)
      await this.repository.delete(behavior)
    })
  }

  private async plan(behavior: Behavior, version: number): Promise<IBehaviorTestPlan> {
    const { id } = behavior
    const draft = await this.version(id, version)
    const running = await this.testRepository.findByBehaviorIdAndStatus(id, 'running')
    if (running.some(({ status }) => status === 'running')) {
      throw new CustomError({
        httpCode: 409,
        code: 'BEHAVIOR_TEST_RUNNING',
        message: `The behavior ${id} is being tested: wait until it ends`,
        humanMessage: 'It is already being tested. Wait until it ends.',
      })
    }
    const metadata = this.store.require(behavior.of)
    const current = this.loader.draft(behavior, draft)
    const { cases } = metadata.tests
    const test = new BehaviorTest({
      behaviorId: id,
      version,
      status: 'running',
      signature: await this.signatureOf(metadata, current),
      cases: newCaseResults(cases, draft.cases),
      usage: [],
      updatedAt: Date.now(),
    })
    await this.testRepository.create(test)
    return { test, metadata, behavior: current, cases: [...cases, ...draft.cases] }
  }

  private async statusOf(behavior: Behavior, number: number): Promise<IBehaviorVersionStatus> {
    const { id } = behavior
    const version = await this.version(id, number)
    const test = await this.testRepository.findOneByBehaviorIdAndVersionOrderByCreatedAtDesc(
      id,
      number,
    )
    const metadata = this.store.require(behavior.of)
    let signature: string | undefined
    let problem: string | undefined
    try {
      signature = await this.signatureOf(metadata, this.loader.draft(behavior, version))
    } catch (error) {
      problem = reasonOf(error)
      logger.warn(`The behavior ${id} (version ${number}) cannot be tested: ${problem}`)
    }
    const needsTest = !signature || test?.signature !== signature
    return {
      version,
      isPublished: behavior.publishedVersion === number,
      test: test ?? undefined,
      needsTest,
      canPublish: !needsTest && test?.status === 'passed',
      problem,
    }
  }

  private async signatureOf(
    metadata: IBehaviorMetadata,
    current: CurrentBehavior<object>,
  ): Promise<string> {
    const { baseContainer, register } = this.tester
    const { bot } = await openTrial(baseContainer, metadata, current, register)
    return signatureOf(metadata, bot)
  }

  private async answerWith(behavior: Behavior, version: BehaviorVersion): Promise<Behavior> {
    version.markPublished()
    await this.versionRepository.update(version)
    behavior.publish(version)
    await this.repository.update(behavior)
    return behavior
  }

  /** What to store of a version: only what the mindset offers. */
  private async check(
    name: string,
    given: Required<ISaveBehaviorReq>,
  ): Promise<Pick<BehaviorVersion, 'values' | 'tools' | 'cases'>> {
    const metadata = this.store.require(name)
    const tools = [...new Set(given.tools)]
    this.catalog.assertOffered(metadata.mindset, tools)
    const values = checkValues(metadata, given.values)
    return { values, tools, cases: await this.checkCases(metadata, given.cases) }
  }

  private async checkCases(
    metadata: IBehaviorMetadata,
    given: BehaviorUserCase[],
  ): Promise<BehaviorUserCase[]> {
    if (given.length === 0) return []
    const { cases: fixed, userCases } = metadata.tests
    if (given.length > userCases.max) {
      throw invalidCases(`no more than ${userCases.max} can be added`)
    }
    const cases = given.map((kase) => {
      const { value, error } = validateModel(kase, modelInfo(BehaviorUserCase))
      if (!isStorable(value)) {
        throw invalidCases(`'${kase.name}' has characters that cannot be stored`)
      }
      if (!error) return JSON.parse(JSON.stringify(value)) as BehaviorUserCase
      const fields = Object.keys(error.properties).join(', ')
      throw invalidCases(`'${kase?.name}' is not valid${fields && `: ${fields}`}`)
    })
    const problem = problemOf([...fixed, ...cases])
    if (problem) throw invalidCases(problem)

    const current = CurrentBehavior.of({ values: {} })
    const { bot } = await openTrial(this.tester.baseContainer, metadata, current)
    const known = new Set(bot.tools().map((tool) => tool.name))
    for (const kase of cases) {
      const named = [...expectedCalls(kase).map(({ tool }) => tool), ...(kase.neverCalls ?? [])]
      const unknown = named.find((tool) => !known.has(tool))
      if (unknown !== undefined) throw invalidCases(`there is no tool called '${unknown}'`)
    }
    return cases
  }

  private metadataOf(of: IConstructor<IMindset>): IBehaviorMetadata {
    const metadata = this.store.of(of)
    if (!metadata) throw new Error(`${of.name} has no behavior in its @mindset`)
    return metadata
  }

  private withLock<T>(id: string, work: (behavior: Behavior) => Promise<T>): Promise<T> {
    return this.locker
      .withKey(`behavior:${id}`)
      .run(async () => work(await this.repository.findOrThrow(id)))
  }
}

function checkValues({ values: Values }: IBehaviorMetadata, given: object) {
  const { value, error } = validateModel<object>(given, modelInfo<object>(Values))
  if (error) {
    const fields = Object.keys(error.properties).join(', ')
    throw new CustomError({
      httpCode: 400,
      code: 'BEHAVIOR_INVALID',
      message: `The behavior is not valid${fields && `: ${fields}`}`,
      info: error,
    })
  }
  const unstorable = Object.entries(value).filter(([, field]) => !isStorable(field))
  if (unstorable.length > 0) {
    const fields = unstorable.map(([name]) => name).join(', ')
    throw new CustomError({
      httpCode: 400,
      code: 'BEHAVIOR_INVALID',
      message: `The behavior is not valid: ${fields} has characters that cannot be stored`,
    })
  }
  if (Object.values(value).some((field) => field instanceof Secret)) {
    throw new Error(`${Values.name}: a behavior keeps no secrets, the model reads it`)
  }
  return JSON.parse(JSON.stringify(value)) as Record<string, any>
}

/** Postgres keeps neither a NUL nor half an emoji, which is what is left of a text that was cut. */
function isStorable(value: unknown): boolean {
  if (typeof value === 'string') return !/[\0\p{Surrogate}]/u.test(value)
  if (typeof value !== 'object' || value === null) return true
  return Object.values(value).every(isStorable)
}

function invalidCases(problem: string): CustomError {
  return new CustomError({
    httpCode: 400,
    code: 'BEHAVIOR_CASES_INVALID',
    message: `The cases are not valid: ${problem}`,
  })
}

/** A version cannot be published: its last test did not pass, or is worth no more. */
export class BehaviorNotPassedError extends CustomError {
  constructor({ version: { version }, test, needsTest, problem }: IBehaviorVersionStatus) {
    const status = needsTest ? undefined : test?.status
    const why = problem
      ? `it cannot be tested: ${problem}`
      : status === 'running'
        ? 'its test has not ended'
        : status
          ? 'it did not pass its last test'
          : 'it has to be tested first'
    super({
      httpCode: 409,
      code: 'BEHAVIOR_NOT_PASSED',
      message: `The version ${version} cannot be published: ${why}`,
      info: { needsTest, test: status },
    })
    this.name = 'BehaviorNotPassedError'
  }
}
