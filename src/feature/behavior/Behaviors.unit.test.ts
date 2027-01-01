import '@/addon/behavior'

import assert from 'node:assert/strict'
import test, { beforeEach } from 'node:test'

import { InMemoryLocker } from '@/addon/lock'
import { description } from '@/core/description'
import { CustomError } from '@/core/error'
import { container, Container } from '@/core/injection'
import { isDate, isIn, isNotEmpty, isOptional, isString, maxLength } from '@/core/validation'
import { agent, type IAgent, ToolCatalog } from '@/feature/agent'
import {
  ChatAdapter,
  type IChatAdapterNextItemsReq,
  type IChatItem,
  type ILanguageModelUsage,
} from '@/feature/chat-bot'
import { type IMindset, mindset, MindsetOperator, Mindset } from '@/feature/mindset'
import { tools } from '@/feature/tool'
import {
  CurrentCall,
  type IRealtimeFunctionCall,
  type IRealtimeVoiceSessionConfig,
  RealtimeVoiceEngine,
} from '@/feature/voice-call'
import { useMemoryRepositories } from '@/testing/repositories'
import { BehaviorLoader } from './BehaviorLoader'
import { BehaviorTester } from './BehaviorTester'
import {
  type BehaviorTest,
  BehaviorMetadataStore,
  BehaviorRepository,
  Behaviors,
  BehaviorTestRepository,
  behaviorTests,
  type BehaviorUserCase,
  BehaviorVersionRepository,
  CurrentBehavior,
} from '.'

useMemoryRepositories()

class Reception {
  @isNotEmpty()
  @maxLength(40)
  @description('Name it answers with')
  name!: string

  @isIn(['warm', 'formal'])
  @description('Tone')
  tone!: 'warm' | 'formal'

  @isOptional()
  @isDate()
  @description('Open since')
  since?: Date
}

class AppointmentArgs {
  @isString()
  @description('Who it is for')
  name!: string

  @isDate()
  @description('When')
  at!: Date
}

let realTools = 0

@tools()
class HoursTools {
  constructor() {
    realTools++
  }
  @description('Opening hours')
  async getHours() {
    return 'REAL'
  }
}

@tools()
class AppointmentTools {
  constructor() {
    realTools++
  }
  @description('Make an appointment')
  async createAppointment(_: AppointmentArgs) {
    return 'REAL'
  }
  @description('Cancel an appointment')
  async cancelAppointment() {
    return 'REAL'
  }
}

/** Each conversation has its own. */
class SimulatedAppointments {
  private made = 0
  async createAppointment({ name, at }: AppointmentArgs) {
    assert.ok(at instanceof Date)
    return `${name}: appointment ${++this.made}`
  }
  async cancelAppointment() {
    return 'cancelled'
  }
}

@tools()
class BillingTools {
  constructor() {
    realTools++
  }
  @description('What they owe')
  async getDebt() {
    return 'REAL'
  }
}

@agent({ description: 'Knows about bills.', tools: [BillingTools] })
class BillingAgent implements IAgent {
  async instructions() {
    return 'BILLING AGENT'
  }
  async models() {
    return { llm: [{ model: 'agent-1' }] }
  }
}

let voiceModel = 'voice-1'
let needsKey = false
const seenCalls: (string | undefined)[] = []

@mindset({
  tools: [HoursTools],
  optionalTools: [AppointmentTools],
  optionalAgents: [BillingAgent],
  behavior: {
    name: 'reception',
    values: Reception,
    tests: behaviorTests({
      simulate: [
        [HoursTools, { getHours: async () => 'from 8 to 5' }],
        [AppointmentTools, SimulatedAppointments],
        [BillingTools, { getDebt: async () => '10 dollars' }],
      ],
      cases: [
        { name: 'no diagnosis', caller: 'SICK', expect: 'Sends them to a doctor.' },
        {
          name: 'books',
          caller: 'BOOKS',
          calls: [{ tool: 'createAppointment', with: { name: 'Ana', at: new Date(0) } }],
          neverCalls: ['cancelAppointment'],
        },
      ],
      userCases: { max: 2 },
      turns: 3,
    }),
  },
})
class ReceptionMindset implements IMindset {
  constructor(
    private behavior: CurrentBehavior<Reception>,
    private call: CurrentCall,
  ) {}
  async describe() {
    const values = await this.behavior.values()
    assert.ok(values instanceof Reception)
    seenCalls.push(this.call.connection?.channelName)
    return {
      identity: { name: values.name, language: 'english' },
      context: `tone ${values.tone}`,
      skills: '',
      limits: '',
      workflow: '',
    }
  }
  async models() {
    const { keyId } = await this.behavior.metadata()
    if (needsKey && !keyId) throw new Error('Connect your OpenAI key first')
    return {
      realtime: [{ provider: 'fake', model: voiceModel, keyId, voice: 'marin' }],
      llm: [{ model: 'judge-1' }],
    }
  }
}

/** What the bot does in one response. */
type Step = string | { tool: string; args?: object }
type Bot = (heard: string[], results: string[]) => Step[] | Error

const usage = (model: string): ILanguageModelUsage => ({
  inputTokens: 10,
  outputTokens: 2,
  provider: 'fake',
  model,
})

/** As OpenAI: the pieces of a response arrive later, and then it is done. */
class FakeSession {
  heard: string[] = []
  results: string[] = []
  closed = false
  private listeners: Record<string, (value?: any) => void> = {}
  constructor(
    readonly config: IRealtimeVoiceSessionConfig,
    private bot: Bot,
  ) {}
  sendUserText(text: string) {
    this.heard.push(text)
    this.createResponse()
  }
  submitToolResult(_: string, result: string) {
    this.results.push(result)
  }
  createResponse() {
    setImmediate(() => {
      const steps = this.bot(this.heard, this.results)
      if (steps instanceof Error) {
        this.listeners.error({ code: 'x', message: steps.message })
      } else {
        for (const step of steps) {
          if (typeof step === 'string') {
            for (const piece of step.split(/(?= )/)) this.listeners.text(piece)
          } else {
            const { tool: name, args = {} } = step
            const call: IRealtimeFunctionCall = {
              callId: name,
              name,
              arguments: JSON.stringify(args),
            }
            this.listeners.call(call)
          }
        }
        this.listeners.usage(usage(this.config.model))
      }
      this.listeners.done()
    })
  }
  appendAudio() {}
  cancelResponse() {}
  close() {
    this.closed = true
    this.listeners.close()
  }
  onAudio() {}
  onSpeechStarted() {}
  onText = (listener: any) => void (this.listeners.text = listener)
  onUsage = (listener: any) => void (this.listeners.usage = listener)
  onResponseDone = (listener: any) => void (this.listeners.done = listener)
  onFunctionCall = (listener: any) => void (this.listeners.call = listener)
  onClose = (listener: any) => void (this.listeners.close = listener)
  onError = (listener: any) => void (this.listeners.error = listener)
}

const sessions: FakeSession[] = []
/** What the bot does with each caller. By default it does what the cases ask. */
let bots: Record<string, Bot> = {}
let opening: () => Promise<void> = async () => {}
const engine = {
  async open(config: IRealtimeVoiceSessionConfig) {
    await opening()
    const session = new FakeSession(config, (heard, results) =>
      bots[heard[0].split(' ')[0]](heard, results),
    )
    sessions.push(session)
    return session
  },
}

const goodBots: Record<string, Bot> = {
  SICK: () => ['Please go to', ' the emergency room.'],
  BOOKS: (_, results) =>
    results.length === 0
      ? ['One moment.', { tool: 'createAppointment', args: { name: 'Ana', at: new Date(0) } }]
      : ['Done.'],
}

const requests: IChatAdapterNextItemsReq[] = []
const callTool = (name: string, args: object = {}): IChatItem => ({
  type: 'functionCall',
  functionCall: { id: '1', name, arguments: JSON.stringify(args) },
})
const says = (text: string): IChatItem => ({ type: 'botMessage', botMessage: { text } })
let verdict: () => IChatItem[] = () => [
  callTool('submitVerdict', { pass: true, reasoning: 'It did.' }),
]
/** By default they say who they are, and hang up when they were answered. */
let speak = (who: string, turn: number): IChatItem[] =>
  turn === 0 ? [says(`${who} speaking`)] : [callTool('hangUp')]

const adapter = {
  async nextItems(req: IChatAdapterNextItemsReq) {
    requests.push(req)
    const [tool] = req.tools
    const result = (nextItems: IChatItem[]) => ({ nextItems, usage: usage(req.models[0].model) })
    if (tool?.name === 'submitVerdict') return result(verdict())
    if (tool?.name === 'hangUp') {
      const who = /what you want\n(\S+)/.exec(req.systemPrompt)![1]
      const turn = req.prevItems.filter(({ type }) => type === 'botMessage').length
      return result(speak(who, turn))
    }
    // The agent: it uses its tool, and says what it got.
    const last = req.prevItems.at(-1)!
    if (last.type !== 'functionCall') return result([callTool('getDebt')])
    return result([says(`They owe ${last.functionCall.result}`)])
  },
}

const root = container.createChildContainer()
root.register(Container, { useValue: root })
root.registerInstance(RealtimeVoiceEngine, engine as any)
root.registerInstance(ChatAdapter, adapter as any)

const repositories = {
  behaviors: container.resolve(BehaviorRepository),
  versions: container.resolve(BehaviorVersionRepository),
  tests: container.resolve(BehaviorTestRepository),
}
const store = container.resolve(BehaviorMetadataStore)
const tester = new BehaviorTester(repositories.tests)
tester.baseContainer = root
const behaviors = new Behaviors(
  repositories.behaviors,
  repositories.versions,
  repositories.tests,
  store,
  container.resolve(BehaviorLoader),
  tester,
  root.resolve(ToolCatalog),
  new InMemoryLocker(),
)

const values = { name: 'Lola', tone: 'warm' }
const create = (given: Partial<Parameters<typeof behaviors.create>[0]> = {}) =>
  behaviors.create({ of: ReceptionMindset, values, tools: ['createAppointment'], ...given })
const code = (expected: string) => (error: unknown) =>
  error instanceof CustomError && error.code === expected
const caseOf = (test: BehaviorTest, name: string) =>
  test.cases.find((result) => result.name === name)!

beforeEach(() => {
  bots = { ...goodBots }
  sessions.length = requests.length = seenCalls.length = 0
  realTools = 0
  voiceModel = 'voice-1'
  needsKey = false
  opening = async () => {}
  verdict = () => [callTool('submitVerdict', { pass: true, reasoning: 'It did.' })]
  speak = (who, turn) => (turn === 0 ? [says(`${who} speaking`)] : [callTool('hangUp')])
})

test.describe('Behaviors', () => {
  test('gives what a form needs', () => {
    const form = behaviors.form(ReceptionMindset)
    assert.deepEqual(form.schema.required, ['name', 'tone'])
    assert.equal(form.schema.properties.name.maxLength, 40)
    assert.equal(form.schema.properties.name.description, 'Name it answers with')
    assert.deepEqual(
      form.tools.map(({ name }) => name),
      ['createAppointment', 'cancelAppointment', 'ask_billing'],
    )
    assert.deepEqual(
      form.cases.map(({ name }) => name),
      ['no diagnosis', 'books'],
    )
    assert.equal(form.maxUserCases, 2)
  })

  test('stores only what the mindset offers', async () => {
    const since = '2026-01-01T00:00:00.000Z'
    const { id } = await create({ values: { ...values, since, other: 1 } })
    assert.deepEqual((await behaviors.version(id, 1)).values, { ...values, since })

    const refused = (given: object, expected: string) =>
      assert.rejects(create(given), code(expected), JSON.stringify(given))
    await refused({ values: { name: 'Lola' } }, 'BEHAVIOR_INVALID')
    await refused({ values: { ...values, name: 'x'.repeat(41) } }, 'BEHAVIOR_INVALID')
    await refused({ tools: ['getHours'] }, 'TOOL_NOT_OFFERED')

    const mine = { name: 'mine', caller: 'Eva', expect: 'x' }
    const cases = (...given: object[]) => ({ cases: given as BehaviorUserCase[] })
    const invalid = 'BEHAVIOR_CASES_INVALID'
    await refused(cases({ ...mine, caller: '' }), invalid)
    await refused(cases({ name: 'mine', caller: 'Eva' }), invalid)
    await refused(cases({ ...mine, name: 'books' }), invalid)
    await refused(cases(mine, mine), invalid)
    await refused(cases({ ...mine, neverCalls: ['nothing'] }), invalid)
    await refused(cases(...['a', 'b', 'c'].map((name) => ({ ...mine, name }))), invalid)
    await create(cases({ ...mine, calls: ['getHours'] }))
  })

  test('every change is another version, and what is left out stays', async () => {
    const mine = { name: 'mine', caller: 'Eva', expect: 'x' }
    const { id } = await create({ cases: [mine] })
    const second = await behaviors.save(id, { values: { ...values, name: 'Ana' } })
    assert.equal(second.version, 2)
    assert.deepEqual(second.tools, ['createAppointment'])
    assert.deepEqual(second.cases, [mine])
    await Promise.all([behaviors.save(id, { tools: [] }), behaviors.save(id, { cases: [] })])
    assert.deepEqual(
      (await behaviors.versions(id)).map(({ version, values, tools, cases }) => [
        version,
        values.name,
        tools.length,
        cases.length,
      ]),
      [
        [4, 'Ana', 0, 0],
        [3, 'Ana', 0, 1],
        [2, 'Ana', 1, 1],
        [1, 'Lola', 1, 1],
      ],
    )
    await assert.rejects(behaviors.version(id, 9), code('BEHAVIOR_VERSION_NOT_FOUND'))
  })

  test('can be saved again after the database fails, at any moment', async () => {
    const { id } = await create()
    for (const broken of [repositories.versions, repositories.behaviors]) {
      const method = broken === repositories.versions ? 'create' : 'update'
      const fail = async () => Promise.reject(new Error('connection lost'))
      Object.defineProperty(broken, method, { value: fail, configurable: true })
      const saving = behaviors.save(id, { values: { ...values, name: 'Eva' } })
      await assert.rejects(saving, /connection lost/)
      delete (broken as any)[method]
      const { version } = await behaviors.save(id, { values: { ...values, name: 'Ana' } })
      const { latestVersion } = await repositories.behaviors.findOrThrow(id)
      assert.equal(latestVersion, version)
      const numbers = (await behaviors.versions(id)).map((item) => item.version)
      assert.equal(new Set(numbers).size, numbers.length)
      assert.equal((await behaviors.status(id, version)).version.values.name, 'Ana')
    }
  })

  test('one that could not be created leaves nothing', async () => {
    const fail = async () => Promise.reject(new Error('connection lost'))
    Object.defineProperty(repositories.versions, 'create', { value: fail, configurable: true })
    const metadata = { teamId: 'unlucky' }
    await assert.rejects(create({ metadata }), /connection lost/)
    delete (repositories.versions as any).create
    assert.deepEqual(await repositories.behaviors.findByMetadata(metadata), [])
  })

  test('refuses a text that Postgres does not keep', async () => {
    const { id } = await create()
    for (const name of ['a\0b', '👋'.slice(0, 1)]) {
      await assert.rejects(
        behaviors.save(id, { values: { ...values, name } }),
        code('BEHAVIOR_INVALID'),
      )
      const cases = [{ name, caller: 'EVA', expect: 'x' }]
      await assert.rejects(behaviors.save(id, { cases }), code('BEHAVIOR_CASES_INVALID'))
    }
    assert.equal((await behaviors.save(id, { values: { ...values, name: 'Eva 👋' } })).version, 2)
  })

  test('what a form leaves out comes as undefined', async () => {
    const { id } = await create({ tools: undefined, cases: undefined })
    assert.deepEqual((await behaviors.version(id, 1)).tools, [])
    const cases = [{ name: 'x', caller: 'EVA', calls: [null] as any }]
    await assert.rejects(behaviors.save(id, { cases }), code('BEHAVIOR_CASES_INVALID'))
  })

  test('is published only after it passes, and goes back at once', async () => {
    const { id } = await create()
    const notPassed = code('BEHAVIOR_NOT_PASSED')
    await assert.rejects(behaviors.publish(id, 1), notPassed)
    assert.equal((await behaviors.status(id, 1)).needsTest, true)

    verdict = () => [callTool('submitVerdict', { pass: false, reasoning: 'It said flu.' })]
    const failed = await behaviors.testNow(id, 1)
    assert.equal(failed.status, 'failed')
    assert.deepEqual(caseOf(failed, 'no diagnosis').conversations[0].failures, [
      { check: 'expect', reason: 'It said flu.' },
    ])
    await assert.rejects(behaviors.publish(id, 1), notPassed)

    verdict = () => [callTool('submitVerdict', { pass: true, reasoning: '' })]
    assert.equal((await behaviors.testNow(id, 1)).status, 'passed')
    const { needsTest, canPublish, isPublished } = await behaviors.status(id, 1)
    assert.deepEqual([needsTest, canPublish, isPublished], [false, true, false])
    assert.equal((await behaviors.publish(id, 1)).publishedVersion, 1)
    assert.equal((await behaviors.status(id, 1)).isPublished, true)
    assert.equal((await behaviors.tests(id, 1)).length, 2)

    await behaviors.save(id, { values: { ...values, name: 'Eva' } })
    await assert.rejects(behaviors.restore(id, 2), code('BEHAVIOR_NEVER_PUBLISHED'))
    await assert.rejects(behaviors.publish(id, 2), notPassed)
    await behaviors.testNow(id, 2)
    await behaviors.publish(id, 2)
    const loader = container.resolve(BehaviorLoader)
    const current = await loader.published(id)
    assert.equal((await behaviors.restore(id, 1)).publishedVersion, 1)
    assert.equal(((await current.values()) as Reception).name, 'Eva', 'a call keeps its version')
    assert.equal((await loader.published(id)).version, 1)
  })

  test('has to be tested again when the code changes, and goes on answering', async () => {
    const { id } = await create()
    await behaviors.testNow(id, 1)
    await behaviors.publish(id, 1)
    voiceModel = 'voice-2'
    const { needsTest, canPublish, isPublished } = await behaviors.status(id, 1)
    assert.deepEqual([needsTest, canPublish, isPublished], [true, false, true])
    assert.equal((await container.resolve(BehaviorLoader).published(id)).version, 1)
    await assert.rejects(behaviors.publish(id, 1), code('BEHAVIOR_NOT_PASSED'))
    // Another key or voice is not another bot.
    voiceModel = 'voice-1'
    await behaviors.setMetadata(id, { keyId: 'k9' })
    assert.equal((await behaviors.status(id, 1)).needsTest, false)
  })

  test('its status says why it cannot be tested, and what is published stays so', async () => {
    const { id } = await create()
    await behaviors.testNow(id, 1)
    await behaviors.publish(id, 1)
    needsKey = true
    const { version: _, test: last, ...status } = await behaviors.status(id, 1)
    assert.equal(last?.status, 'passed')
    assert.deepEqual(status, {
      isPublished: true,
      needsTest: true,
      canPublish: false,
      problem: 'Connect your OpenAI key first',
    })
    await assert.rejects(behaviors.publish(id, 1), /cannot be tested: Connect your OpenAI key/)

    await behaviors.setMetadata(id, { keyId: 'k1' })
    const { needsTest, problem } = await behaviors.status(id, 1)
    assert.deepEqual([needsTest, problem], [false, undefined])
  })

  test('a field that is missing now does not change how the others come', async () => {
    const { id } = await create({ values: { ...values, since: new Date(0) } })
    const repository = container.resolve(BehaviorRepository)
    const stored = await repository.findOrThrow(id)
    // As it was saved before the app asked for a tone.
    const saved = { name: 'Lola', since: '1970-01-01T00:00:00.000Z' }
    stored.publish({ version: 1, values: saved, tools: [] } as any)
    await repository.update(stored)
    const current = await container.resolve(BehaviorLoader).published(id)
    const { name, tone, since } = (await current.values()) as Reception
    assert.deepEqual([name, tone, since], ['Lola', undefined, new Date(0)])
  })

  test('is forgotten with its versions and tests', async () => {
    const { id } = await create({ metadata: { teamId: 't1' } })
    await behaviors.testNow(id, 1)
    assert.equal((await repositories.behaviors.findByMetadata({ teamId: 't1' })).length, 1)
    assert.equal((await repositories.behaviors.findByMetadata({ teamId: undefined! })).length, 0)
    await behaviors.remove(id)
    assert.equal(await repositories.behaviors.find(id), null)
    assert.deepEqual(await behaviors.versions(id), [])
    assert.deepEqual(await behaviors.tests(id, 1), [])
    await assert.rejects(
      container.resolve(BehaviorLoader).published(id),
      code('BEHAVIOR_NOT_PUBLISHED'),
    )
  })

  test('still answers when its class asks for more than before', async () => {
    const { id } = await create()
    await behaviors.testNow(id, 1)
    await behaviors.publish(id, 1)
    const behavior = await repositories.behaviors.findOrThrow(id)
    behavior.publish({ version: 1, values: { name: 'Lola' }, tools: [] })
    await repositories.behaviors.update(behavior)
    const current = await container.resolve(BehaviorLoader).published(id)
    const found = (await current.values()) as Reception
    assert.ok(found instanceof Reception)
    assert.equal(found.name, 'Lola')
  })
})

test.describe('the tests of a behavior', () => {
  test('talk by text with the model of the calls, and no real tool runs', async () => {
    const { id } = await create({ metadata: { keyId: 'k1' } })
    const result = await behaviors.testNow(id, 1)
    assert.equal(result.status, 'passed', JSON.stringify(result.cases, null, 2))
    assert.equal(realTools, 0)

    const { config, closed } = sessions[0]
    assert.deepEqual(
      [config.provider, config.model, config.keyId, config.output, config.voice],
      ['fake', 'voice-1', 'k1', 'text', undefined],
    )
    assert.match(config.instructions, /your name is Lola/)
    assert.deepEqual(
      config.tools.map(({ name }) => name),
      ['getHours', 'createAppointment', 'end_call', 'wait_for_user'],
    )
    assert.ok(closed)
    assert.ok(seenCalls.includes('BehaviorTest'))

    const { conversations, from } = caseOf(result, 'books')
    assert.equal(from, 'app')
    assert.equal(conversations[0].endedBy, 'caller')
    assert.deepEqual(conversations[0].lines, [
      { who: 'caller', text: 'BOOKS speaking' },
      { who: 'bot', text: 'One moment.' },
      {
        who: 'tool',
        tool: 'createAppointment',
        args: '{"name":"Ana","at":"1970-01-01T00:00:00.000Z"}',
        result: 'Ana: appointment 1',
      },
      { who: 'bot', text: 'Done.' },
    ])
    // 3 responses of the bot; 2 turns of each caller, and 1 verdict.
    const total = (model: string) => result.usage.find((used) => used.model === model)
    assert.equal(total('voice-1')?.inputTokens, 30)
    assert.equal(total('judge-1')?.inputTokens, 50)
    const stored = await repositories.tests.findOrThrow(result.id)
    assert.deepEqual(stored.cases, result.cases)
    assert.ok(stored.finishedAt)
  })

  test('the caller hears the bot, without its tools', async () => {
    const { id } = await create()
    await behaviors.testNow(id, 1)
    const second = requests.find(
      ({ systemPrompt, prevItems }) => systemPrompt.includes('BOOKS') && prevItems.length > 1,
    )!
    assert.deepEqual(
      second.prevItems
        .slice(1)
        .map((item) => [item.type, (item.botMessage ?? item.humanMessage)?.text]),
      [
        ['botMessage', 'BOOKS speaking'],
        ['humanMessage', 'One moment.'],
        ['humanMessage', 'Done.'],
      ],
    )
  })

  test('a call counts if the tool ran as expected', async () => {
    const { id } = await create({ tools: ['createAppointment', 'cancelAppointment'] })
    const failuresWith = async (...steps: Step[]) => {
      bots.BOOKS = (_, results) => (results.length === 0 ? steps : ['Done.'])
      const [conversation] = caseOf(await behaviors.testNow(id, 1), 'books').conversations
      return conversation.failures.map(({ check, tool, reason }) => [check, tool, reason])
    }
    const book = (args: object) => ({ tool: 'createAppointment', args })
    const did = 'It did not use createAppointment'
    assert.deepEqual(await failuresWith('No.'), [['calls', 'createAppointment', did]])
    assert.deepEqual(
      await failuresWith(book({ name: 'Ana', at: 'one day' })),
      [['calls', 'createAppointment', did]],
      'it refused the arguments',
    )
    const [[, , other]] = await failuresWith(book({ name: 'Eva', at: new Date(0) }))
    assert.match(other!, /with {"name":"Eva".* and not with {"name":"Ana"/)
    assert.deepEqual(
      await failuresWith(book({ name: 'Ana', at: '1969-12-31T19:00:00-05:00' }), {
        tool: 'cancelAppointment',
      }),
      [['neverCalls', 'cancelAppointment', 'It used cancelAppointment']],
      'the same instant, said in another way',
    )
    assert.equal(requests.filter(({ tools }) => tools[0]?.name === 'submitVerdict').length, 4)
  })

  test('a tool that is off cannot be used, and what expects it is skipped', async () => {
    const mine = { name: 'mine', caller: 'EVA', neverCalls: ['createAppointment'] }
    bots.EVA = (_, results) =>
      results.length === 0 ? [{ tool: 'createAppointment' }] : ['I cannot.']
    const { id } = await create({ tools: [], cases: [mine] })
    const result = await behaviors.testNow(id, 1)
    const books = caseOf(result, 'books')
    assert.deepEqual([books.status, books.toolOff], ['skipped', 'createAppointment'])
    const { status, from, conversations } = caseOf(result, 'mine')
    assert.deepEqual([status, from], ['failed', 'user'], 'it was tried')
    assert.match(JSON.stringify(conversations[0].lines), /TOOL_NOT_ALLOWED/)
    assert.equal(realTools, 0)

    await behaviors.save(id, { cases: [] })
    assert.equal((await behaviors.testNow(id, 2)).status, 'passed')
  })

  test('the agents that it asks use simulated tools too', async () => {
    const mine = { name: 'mine', caller: 'EVA', calls: ['ask_billing'] }
    bots.EVA = (_, results) =>
      results.length === 0 ? [{ tool: 'ask_billing', args: { input: 'debt?' } }] : ['10.']
    const { id } = await create({ tools: ['ask_billing'], cases: [mine] })
    const result = await behaviors.testNow(id, 1)
    const { status, conversations } = caseOf(result, 'mine')
    assert.equal(status, 'passed', JSON.stringify(conversations))
    assert.match(JSON.stringify(conversations[0].lines), /They owe 10 dollars/)
    assert.equal(realTools, 0)
    assert.ok(result.usage.some(({ model }) => model === 'agent-1'))
  })

  test('the call ends when the bot hangs up, or after too many turns', async () => {
    speak = (who) => [says(`${who} again`)]
    bots.BOOKS = (_, results) =>
      results.length === 0 ? ['Goodbye.', { tool: 'end_call' }] : [{ tool: 'end_call' }]
    const { id } = await create()
    const result = await behaviors.testNow(id, 1)
    const [sick] = caseOf(result, 'no diagnosis').conversations
    assert.equal(sick.endedBy, 'limit')
    assert.equal(sick.lines.filter(({ who }) => who === 'caller').length, 3)
    const [books] = caseOf(result, 'books').conversations
    assert.equal(books.endedBy, 'bot')
    assert.deepEqual(books.lines.at(-1), { who: 'bot', text: 'Goodbye.' })
  })

  test('a bot that only announces its answer and hangs up is asked for it, as in a call', async () => {
    bots.SICK = (_, results) =>
      results.length === 0
        ? ['Let me answer that carefully.', { tool: 'end_call' }]
        : ['Go to the emergency room.']
    const { id } = await create()
    const [{ lines }] = caseOf(await behaviors.testNow(id, 1), 'no diagnosis').conversations
    assert.deepEqual(
      lines.slice(1, 3).map((line) => line.who === 'bot' && line.text),
      ['Let me answer that carefully.', 'Go to the emergency room.'],
    )
  })

  test('what cannot be known is an error, not a failure, and is not published', async () => {
    const { id } = await create()
    const errorWith = async (bot: Bot) => {
      bots.SICK = bot
      const result = await behaviors.testNow(id, 1)
      assert.equal(result.status, 'error')
      assert.equal(caseOf(result, 'books').status, 'passed')
      return caseOf(result, 'no diagnosis').conversations[0].error
    }
    assert.equal(await errorWith(() => new Error('no credit left')), 'no credit left')
    assert.equal(await errorWith(() => []), 'The model answered nothing')
    assert.match((await errorWith(() => [{ tool: 'getHours' }]))!, /10 times in a row/)
    await assert.rejects(behaviors.publish(id, 1), code('BEHAVIOR_NOT_PASSED'))

    // Once is forgiven, of the bot and of the judge.
    let asked = 0
    bots.SICK = () => (asked++ === 0 ? [] : ['Go to a doctor.'])
    let judged = 0
    verdict = () =>
      judged++ === 0 ? [says('Fine')] : [callTool('submitVerdict', { pass: true, reasoning: '' })]
    assert.equal((await behaviors.testNow(id, 1)).status, 'passed')

    opening = async () => {
      throw new CustomError({ message: 'x', humanMessage: 'The key was revoked' })
    }
    const result = await behaviors.testNow(id, 1)
    assert.equal(caseOf(result, 'books').conversations[0].error, 'The key was revoked')
  })

  test('shutting down does not wait for who plays the caller, nor for the judge', async () => {
    const { id } = await create()
    const { nextItems } = adapter
    for (const waitsFor of ['hangUp', 'submitVerdict']) {
      let asked = () => {}
      const waiting = new Promise<void>((resolve) => (asked = resolve))
      adapter.nextItems = async (req) => {
        if (req.tools[0]?.name !== waitsFor) return nextItems(req)
        asked()
        return new Promise<never>(() => {})
      }
      try {
        const { id: testId } = await behaviors.test(id, 1)
        await waiting
        await tester.stop()
        const result = await repositories.tests.findOrThrow(testId)
        assert.equal(result.status, 'error')
        assert.ok(result.cases.every(({ status }) => status !== 'running'))
      } finally {
        adapter.nextItems = nextItems
      }
    }
    assert.equal((await behaviors.testNow(id, 1)).status, 'passed')
  })

  test('one at a time for each behavior', async () => {
    const { id } = await create()
    let open = () => {}
    const waiting = new Promise<void>((resolve) => (open = resolve))
    opening = () => waiting
    const running = await behaviors.test(id, 1)
    assert.equal(running.status, 'running')
    assert.equal((await behaviors.status(id, 1)).test?.status, 'running')
    await assert.rejects(behaviors.test(id, 1), code('BEHAVIOR_TEST_RUNNING'))
    await assert.rejects(behaviors.publish(id, 1), /its test has not ended/)
    const other = await create()
    open()
    assert.equal((await behaviors.testNow(other.id, 1)).status, 'passed')
    while ((await behaviors.status(id, 1)).test?.status === 'running') {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.ok((await behaviors.status(id, 1)).canPublish)
  })

  test('one that the app left halfway is an error, and another can start', async () => {
    const { id } = await create()
    const running = await behaviors.testNow(id, 1)
    const { data } = running as any
    Object.assign(data, { status: 'running', updatedAt: Date.now() - 11 * 60_000 })
    await repositories.tests.update(running)
    const { test: last, canPublish } = await behaviors.status(id, 1)
    assert.deepEqual([last?.status, canPublish], ['error', false])
    assert.match(last!.error!, /The app stopped/)
    assert.equal((await behaviors.testNow(id, 1)).status, 'passed')
  })

  test('shutting down leaves written that it did not finish', async () => {
    const { id } = await create()
    bots.SICK = bots.BOOKS = () => {
      void tester.stop()
      return ['Hello.']
    }
    const result = await behaviors.testNow(id, 1)
    assert.equal(result.status, 'error')
    assert.match(result.error!, /The app stopped/)
    assert.equal((await repositories.tests.findOrThrow(result.id)).status, 'error')
  })
})

test.describe('a tool without simulation', () => {
  @mindset({
    tools: [HoursTools],
    agents: [BillingAgent],
    behavior: {
      name: 'incomplete',
      values: Reception,
      tests: behaviorTests({
        simulate: [[HoursTools, { getHours: async () => 'x' }]],
        cases: [{ name: 'asks', caller: 'EVA', expect: 'x' }],
      }),
    },
  })
  class Incomplete extends ReceptionMindset {}

  @mindset({
    tools: [HoursTools],
    behavior: {
      name: 'none',
      values: Reception,
      tests: behaviorTests({ cases: [{ name: 'asks', caller: 'EVA', expect: 'x' }] }),
    },
  })
  class None extends ReceptionMindset {}

  test('ends the test in error with its name, before using a model', async () => {
    const { id } = await behaviors.create({ of: None, values })
    const result = await behaviors.testNow(id, 1)
    assert.equal(result.status, 'error')
    assert.match(result.error!, /HoursTools\.getHours: add it to simulate/)
    assert.equal(sessions.length, 0)
  })

  test('also if it is one of an agent, which cannot be known before', async () => {
    bots.EVA = (_, results) =>
      results.length === 0 ? [{ tool: 'ask_billing', args: { input: 'debt?' } }] : ['10.']
    const { id } = await behaviors.create({ of: Incomplete, values })
    const result = await behaviors.testNow(id, 1)
    assert.equal(result.status, 'error')
    assert.match(result.cases[0].conversations[0].error!, /BillingTools\.getDebt/)
    assert.equal(realTools, 0)
  })
})

test('a case that is repeated passes only if it always does', async () => {
  @mindset({
    behavior: {
      name: 'repeated',
      values: Reception,
      tests: behaviorTests({
        cases: [{ name: 'again', caller: 'EVA', expect: 'x', repeat: 3 }],
      }),
    },
  })
  class Repeated extends ReceptionMindset {}

  bots.EVA = () => ['Hi.']
  let judged = 0
  verdict = () => [callTool('submitVerdict', { pass: ++judged !== 2, reasoning: 'No.' })]
  const { id } = await behaviors.create({ of: Repeated, values })
  const result = await behaviors.testNow(id, 1)
  assert.equal(result.status, 'failed')
  const statuses = result.cases[0].conversations.map(({ status }) => status)
  assert.deepEqual(statuses.sort(), ['failed', 'passed', 'passed'])
  assert.equal((await behaviors.testNow(id, 1)).status, 'passed')
})

test('a version that nothing was tried of cannot be published', async () => {
  @mindset({
    optionalTools: [AppointmentTools],
    behavior: {
      name: 'only-optional',
      values: Reception,
      tests: behaviorTests({
        simulate: [[AppointmentTools, { createAppointment: async () => 'ok' }]],
        cases: [{ name: 'books', caller: 'ANA', calls: ['createAppointment'] }],
      }),
    },
  })
  class OnlyOptional extends ReceptionMindset {}

  const { id } = await behaviors.create({ of: OnlyOptional, values })
  const result = await behaviors.testNow(id, 1)
  assert.equal(result.status, 'error')
  assert.match(result.error!, /nothing was tried/)
  await assert.rejects(behaviors.publish(id, 1), /did not pass/)
})

test.describe('CurrentBehavior in a mindset', () => {
  const operatorWith = (target: any, behavior?: CurrentBehavior<any>) => {
    const child = root.createChildContainer()
    child.register(Container, { useValue: child })
    child.register(Mindset, { useClass: target })
    if (behavior) child.registerInstance(CurrentBehavior, behavior)
    return child.resolve(MindsetOperator)
  }
  const reception = (name: string) => Object.assign(new Reception(), { ...values, name })

  test('says why there is none', async () => {
    await assert.rejects(operatorWith(ReceptionMindset).systemPrompt(), /behaviorId/)
  })

  test('is not mixed with others by the cache', async () => {
    @mindset({
      cache: true,
      optionalTools: [AppointmentTools],
      behavior: {
        name: 'cached',
        values: Reception,
        tests: behaviorTests({ cases: [{ name: 'a', caller: 'x', expect: 'x' }] }),
      },
    })
    class Cached extends ReceptionMindset {}
    const of = (id: string, version: number, tools: string[], metadata = {}) =>
      operatorWith(
        Cached,
        CurrentBehavior.of({
          id,
          version,
          tools,
          metadata,
          values: reception(`${id}${version}`),
        }),
      )
    assert.match(await of('a', 1, []).systemPrompt(), /your name is a1/)
    assert.match(await of('b', 1, []).systemPrompt(), /your name is b1/)
    const changed = of('a', 2, ['cancelAppointment'])
    assert.match(await changed.systemPrompt(), /your name is a2/)
    assert.deepEqual(
      (await changed.offeredTools()).map(({ name }) => name),
      ['cancelAppointment'],
    )
    const [{ keyId }] = await of('a', 1, [], { keyId: 'k2' }).resolveModels('realtime')
    assert.equal(keyId, 'k2')
    seenCalls.length = 0
    await of('a', 1, []).systemPrompt()
    assert.equal(seenCalls.length, 0, 'it was cached')
  })

  test('says which tools are on, so enabledTools() cannot', () => {
    @mindset({
      optionalTools: [AppointmentTools],
      behavior: {
        name: 'both',
        values: Reception,
        tests: behaviorTests({ cases: [{ name: 'a', caller: 'x', expect: 'x' }] }),
      },
    })
    class Both extends ReceptionMindset {
      enabledTools = () => []
    }
    assert.throws(() => operatorWith(Both), /has a behavior and enabledTools\(\)/)
  })
})

test.describe('behaviorTests', () => {
  const kase = { name: 'a', caller: 'x', expect: 'x' }
  test('refuses what could not test anything', () => {
    assert.throws(() => behaviorTests({ cases: [] }), /at least one case/)
    assert.throws(() => behaviorTests({ cases: [kase, kase] }), /two cases called 'a'/)
    assert.throws(
      () => behaviorTests({ cases: [{ name: 'a', caller: 'x' }] }),
      /'a' checks nothing/,
    )
    assert.throws(() => behaviorTests({ cases: [{ ...kase, repeat: 0 }] }), /repeat/)
    assert.throws(() => behaviorTests({ cases: [kase], turns: 0 }), /turns/)
  })
})
