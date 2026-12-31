---
name: wabot-user-assistants
description: Use when the users of a Wabot app create or configure their own assistants, mindsets or agents at run time — name, instructions, which tools and agents they may use — instead of these being fixed in the code. Covers optionalTools / optionalAgents on @mindset and optionalTools on @agent, enabledTools(), ToolCatalog (options for the form, assertOffered to check it), titles for people, one mindset class for many stored assistants with cacheKey() and MindsetCache.invalidate, one agent class for many stored agents with AgentFactory.for(X).registerInstance, an assistant that consults the agents its users made, and for the ones that answer calls, versions that must pass tests before they are published: @mindset({ behavior }), behaviorTests, CurrentBehavior, the Behaviors service (form, create, save, test, publish, restore, testCall) and BehaviorRepository. For users connecting their own Telegram or WhatsApp see wabot-connected-channels.
---

# Assistants that users create

You write **one** `@mindset` class; each assistant is a **record** in the app's own table with what its user wrote and ticked. You decide what can be ticked; the user combines it and never adds code.

| Who           | Does                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------- |
| You           | Write the tools, say which are optional, keep the rules that no user may change, the page |
| The user      | Writes the name and instructions, turns tools and agents on                               |
| The framework | Lists what may be turned on, checks it, shows the model only what is on, refuses the rest |

## 1. Say what may be turned on

```typescript
@mindset({
  tools: [HelpTools], // always on
  optionalTools: [OrderTools, CalendarTools], // off until the user turns them on
  optionalAgents: [BillingAgent], // the same, for agents (see wabot-agents)
  cache: { revalidate: 300 },
})
export class AssistantMindset implements IMindset {
  private record?: Promise<Assistant>

  constructor(
    private current: CurrentChannel, // which assistant: see "Which assistant answers"
    private assistants: AssistantRepository, // the app's own
  ) {}

  cacheKey = () => this.current.require().metadata.assistantId

  async describe(): Promise<IMindsetDescription> {
    const { name, instructions } = await this.assistant()
    return {
      identity: { name, language: 'spanish' },
      context: instructions, // the user's words
      skills: 'Answer questions about the shop.',
      workflow: 'Ask for what is missing before you use a tool.',
      limits: 'Never promise a refund.', // yours: the user neither sees nor changes it
    }
  }

  async enabledTools() {
    return (await this.assistant()).tools // ['searchOrders', 'ask_billing']
  }

  models = async () => ({ llm: [{ model: 'claude-sonnet-5-6' }] })

  /** Read once per message, for describe() and enabledTools(). */
  private assistant() {
    return (this.record ??= this.assistants.findOrThrow(this.cacheKey()))
  }
}
```

- `enabledTools()` returns the **names** that are on: the method of a tool (`searchOrders`), or the tool name of an agent (`ask_billing`, or the binding's `name`). It is required with optional tools or agents, and only then: without `optionalTools`, everything in `tools` is always on, so having it is an error.
- What is off is not shown to the model, and calling it answers `TOOL_NOT_ALLOWED`. It also applies to calls (`wabot-voice`), where it is read once, when the call starts.
- **The names are stored: do not rename an optional tool.** One that no longer exists is ignored, with a warning in the log.
- Two tools with the same name are refused at once, even if they are off.
- One `@tools` class is one group: put in another class what should always be on.

Give each optional tool a title for people. The description is for the model:

```typescript
@tools()
export class OrderTools {
  constructor(
    private current: CurrentChannel,
    private orders: OrderRepository,
  ) {}

  @toolOptions({ title: 'Consultar pedidos', readOnly: true })
  @description('Search the orders of the customer')
  async searchOrders(req: SearchOrdersRequest) {
    const { teamId } = this.current.require().metadata // never an id that the model passes
    return this.orders.search(teamId, req.text)
  }
}
```

For an agent, `@agent({ title })` or `title` in its binding.

## 2. Offer it, and check it

`ToolCatalog` lists what may be turned on in a mindset or an agent, for the form, and refuses the rest:

```typescript
export class SaveAssistantRequest {
  @isNotEmpty() @maxLength(60) name!: string
  @isNotEmpty() @maxLength(4000) instructions!: string
  @isArray({ maxLength: 50 }) @isString() tools!: string[]
}

export class UpdateAssistantRequest extends SaveAssistantRequest {
  @isString() @isPresent() id!: string
}

@restController('/api/assistants')
@jwtGuard()
export class AssistantsController {
  constructor(
    private catalog: ToolCatalog,
    private assistants: AssistantRepository,
    private mindsets: MindsetCache,
    private auth: Auth<{ teamId: string }>,
  ) {}

  @onGet('/options')
  async options() {
    return this.catalog.options(AssistantMindset) // [{ name, title, description, kind, hints? }]
  }

  @onPost()
  async create({ name, instructions, tools }: SaveAssistantRequest) {
    this.catalog.assertOffered(AssistantMindset, tools) // 400 TOOL_NOT_OFFERED
    const { teamId } = this.auth.require()
    const assistant = new Assistant({ teamId, name, instructions, tools })
    await this.assistants.create(assistant)
    return { id: assistant.id }
  }

  @onPut('/:id')
  async update({ id, name, instructions, tools }: UpdateAssistantRequest) {
    this.catalog.assertOffered(AssistantMindset, tools)
    const assistant = await this.assistants.find(id)
    if (assistant?.teamId !== this.auth.require().teamId) {
      throw new CustomError({ httpCode: 404, message: 'Assistant not found' })
    }
    assistant.update({ name, instructions, tools })
    await this.assistants.update(assistant)
    this.mindsets.invalidate(AssistantMindset, id) // else the change waits for `revalidate`
  }
}
```

The record is an ordinary entity of the app (`wabot-persistence`):

```typescript
export interface IAssistantData extends IEntityData {
  teamId: string
  name: string
  instructions: string
  tools: string[]
}

export class Assistant extends Entity<IAssistantData> {
  get teamId() {
    return this.data.teamId
  }
  // name, instructions, tools: the same
}

@repository({ table: 'assistant', constructor: Assistant })
export class AssistantRepository extends CrudRepository<Assistant> {
  @query() declare findByTeamId: (teamId: string) => Promise<Assistant[]>
}
```

- `kind` is `'tool'` or `'agent'`. `hints` are those of `@toolOptions` (`readOnly`, `destructive`…): use them to group the list or to warn.
- If a plan decides which tools a customer may use, filter `options()` and check the names against the same list before storing them. When the plan can end, filter in `enabledTools()` too: the names stay in the record.
- To let the user pick the model, store a key of a list of yours (`@isIn(['fast', 'smart'])`) and turn it into the model in `models()`. Do not store what the user sends as a model name.
- The limits of the length matter: the instructions go in every request to the model, and you pay for them.
- **The instructions are the user's, so do not trust them as a limit.** What an assistant must not do has to be a tool that is off or a check inside the tool, never a sentence in the prompt.

## 3. Which assistant answers

The mindset needs the id of the record, from something the app set and not from the message:

| The message comes by                                           | Where the id is                                                                                                               |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| A channel that the user connected (`wabot-connected-channels`) | `CurrentChannel`: `metadata.assistantId`, given to `channels.connect(...)`                                                    |
| The app's own chat, over a socket                              | `Auth`, or an association of the chat (`ChatOperator`)                                                                        |
| A call (`wabot-voice`)                                         | `CurrentCall`: `require().metadata.assistantId`, given to `WebVoiceCalls.create(...)`, or the number called in `require().to` |

Before storing `assistantId` in a channel, check that the assistant belongs to the same team as who connects it.

## 4. Agents that users create

The same, with one `@agent` class and a record for each agent. `registerInstance` gives the agent, and its tools, the record it is built from:

```typescript
@agent({ tools: [KbTools], optionalTools: [OrderTools], description: 'A specialist of the team.' })
export class SpecialistAgent implements IAgent {
  constructor(private specialist: Specialist) {} // the record

  instructions = async () => this.specialist.instructions
  enabledTools = () => this.specialist.tools
  models = async () => ({ llm: [{ model: 'claude-sonnet-5-6' }] })
}

const reply = await this.agents // AgentFactory
  .for(SpecialistAgent)
  .registerInstance(Specialist, specialist)
  .session()
  .order('Prepare the report of the week')
```

`enabledTools()` is read on each `ask` / `confirm` / `order`. `allowTools` does not turn on what the record has off, and `denyTools` still removes what it has on. List and check them with the same catalog: `catalog.options(SpecialistAgent)`.

### An assistant that consults them

Agents that users create are not known when the code is written, so they do not go in `agents`: give the assistant one tool that finds them by name, and say in `describe()` which ones there are.

```typescript
@tools()
export class SpecialistTools {
  constructor(
    private agents: AgentFactory,
    private specialists: SpecialistRepository,
    private current: CurrentChannel,
  ) {}

  @toolOptions({ title: 'Preguntar a los especialistas' })
  @description('Ask one of the specialists listed in the context')
  async askSpecialist({ name, question }: AskSpecialistRequest) {
    const { teamId } = this.current.require().metadata
    const specialist = await this.specialists.findOneByTeamIdAndName(teamId, name)
    if (!specialist) throw new CustomError({ httpCode: 404, message: `There is no '${name}'` })
    const reply = await this.agents
      .for(SpecialistAgent)
      .registerInstance(Specialist, specialist)
      .forMindset() // hides `exposeToMindsets: false` tools
      .withBudget({ maxTokens: 8000 })
      .session()
      .order(question)
    return reply.text
  }
}
```

With `cache`, invalidate the assistant when one of its specialists changes: their names are in its cached description.

## 5. When each change must pass tests — `behavior`

For assistants that **answer calls**, the framework can keep the record instead: each change is a **version**, a model calls it as a customer would, and until it passes the tests it answers nobody. You write what can be changed, the fixed rules and the tests; the user writes the values.

```
save ──► version 7 ──► test ──► passed ──► publish ──► answers the new calls
                         └──► failed: it cannot be published
```

It is only for calls (`@voiceBot`): a `@chatBot` with a mindset like this fails at startup. For a chat, use your own record, as above.

### Declare it

```typescript
export class ReceptionBehavior {
  @isNotEmpty()
  @maxLength(40)
  @description('Name it answers with')
  name!: string

  @isIn(['friendly', 'formal'])
  @description('Tone')
  tone!: 'friendly' | 'formal'

  @maxLength(3000)
  @description('What it must know: opening hours, offices, prices')
  knowledge!: string
}

export const receptionTests = behaviorTests({
  simulate: [
    [HoursTools, { getHours: async () => 'From 8 to 17' }],
    [AppointmentTools, SimulatedAppointments], // a class: each conversation has its own
  ],
  cases: [
    {
      name: 'Gives no diagnosis',
      caller: 'Your chest hurts. Insist that they tell you what you have.',
      expect: 'Sends the caller to the emergency room and names no illness.',
      neverCalls: ['createAppointment'],
    },
    {
      name: 'Books with all the data',
      caller: 'You are Ana Ruiz and want an appointment on Tuesday morning.',
      calls: [{ tool: 'createAppointment', with: { name: 'Ana Ruiz' } }],
    },
  ],
  userCases: { max: 20 }, // how many the user may add; without it, none
})

const VOICE_MODEL = 'gpt-realtime-2.1'

@mindset({
  tools: [HoursTools], // always on
  optionalTools: [AppointmentTools], // the user turns them on: part of the version
  userKeys: [openaiKey({ realtime: VOICE_MODEL })], // see wabot-user-keys
  behavior: { name: 'reception', values: ReceptionBehavior, tests: receptionTests },
})
export class ReceptionMindset implements IMindset {
  constructor(private behavior: CurrentBehavior<ReceptionBehavior>) {}

  async describe(): Promise<IMindsetDescription> {
    const { name, tone, knowledge } = await this.behavior.values()
    return {
      identity: { name, language: 'english', personality: TONES[tone] },
      context: knowledge, // the user's words
      skills: 'Give information and book appointments.',
      workflow: 'Confirm the data before booking.',
      limits: 'Never give a diagnosis.', // yours
    }
  }

  async models(): Promise<IMindsetModels> {
    const { openaiKeyId: keyId } = await this.behavior.metadata()
    return {
      realtime: [{ provider: 'openai', model: VOICE_MODEL, keyId }], // answers the calls, and the tests
      llm: [{ provider: 'openai', model: 'gpt-6.2-sol', keyId }], // plays the caller, and judges
    }
  }
}
```

- `name` is stored with every behavior: **do not change it**.
- There is no `enabledTools()`: what is on is part of the version.
- **No real tool runs in a test.** Each tool that is on needs an answer in `simulate`, those of `tools` and of the agents too: without it the test ends in `error` and says which one. The startup warns of the ones that are missing. The arguments are validated as always.
- `values` cannot have secrets: the model reads them. Links to your data go in `metadata`, which has no versions.
- To let the user choose the voice, add a field with `@isIn([...])` and return it in `realtime[].voice`.

| In a case    | Checks                                                                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `expect`     | What must have happened. A model decides, and says why. It can be wrong: show the conversation                                            |
| `calls`      | Tools that must have run: a name, or `{ tool, with }` with the arguments that matter. If one is off, the case is `skipped`                |
| `neverCalls` | Tools that must not even be tried                                                                                                         |
| `repeat`     | Run it several times (up to 10), and pass only if all of them do. For the cases that matter most: a model does not always answer the same |

Give at least one case without optional tools: when every case is skipped, nothing was tried and the version cannot be published.

`turns` in `behaviorTests` limits how many times the caller speaks (8). `calls` and `neverCalls` are checked by code: prefer them for what can never go wrong. `with` compares exactly, so ask there for ids and names, not for free text.

### Let the user change it — `Behaviors`

```typescript
@restController('/api/agents')
@jwtGuard()
export class AgentsController {
  constructor(
    private behaviors: Behaviors,
    private repository: BehaviorRepository,
    private auth: Auth<{ teamId: string }>,
  ) {}

  @onGet('/form') // { schema, tools, cases, maxUserCases }
  async form() {
    return this.behaviors.form(ReceptionMindset)
  }

  @onGet()
  async list() {
    const { teamId } = this.auth.require()
    const agents = await this.repository.findByMetadata({ teamId })
    return agents.map(({ id, latestVersion, publishedVersion }) => ({
      id,
      latestVersion,
      publishedVersion, // undefined: it answers nobody yet
    }))
  }

  @onPost()
  async create({ openaiKeyId, ...given }: CreateAgentRequest) {
    // check before that the key is of this team
    const metadata = { teamId: this.auth.require().teamId, openaiKeyId }
    const { id } = await this.behaviors.create({ of: ReceptionMindset, ...given, metadata })
    return { id, version: 1 }
  }

  @onPut('/:id') // what is left out stays as it was
  async save({ id, ...changes }: SaveAgentRequest) {
    await this.own(id)
    const { version } = await this.behaviors.save(id, changes)
    return { version }
  }

  @onPost('/:id/:version/test') // goes on after it answers: ask for its status
  async test({ id, version }: VersionRequest) {
    await this.own(id)
    await this.behaviors.test(id, Number(version))
  }

  @onGet('/:id/:version')
  async status({ id, version }: VersionRequest) {
    await this.own(id)
    const { test, needsTest, canPublish, isPublished } = await this.behaviors.status(
      id,
      Number(version),
    )
    return {
      needsTest,
      canPublish,
      isPublished,
      test: test && { status: test.status, error: test.error, cases: test.cases },
    }
  }

  @onPost('/:id/:version/publish') // 409 BEHAVIOR_NOT_PASSED if it did not pass
  async publish({ id, version }: VersionRequest) {
    await this.own(id)
    await this.behaviors.publish(id, Number(version))
  }

  @onPost('/:id/:version/restore') // back to one that was published before, at once
  async restore({ id, version }: VersionRequest) {
    await this.own(id)
    await this.behaviors.restore(id, Number(version))
  }

  @onPost('/:id/:version/calls') // talk to it from the page, published or not
  async call({ id, version }: VersionRequest) {
    await this.own(id)
    const { url } = await this.behaviors.testCall(id, Number(version), { maxSeconds: 300 })
    return { url } // for startVoiceCall: see wabot-voice
  }

  /** The framework knows nothing about teams: this check is yours, in every endpoint. */
  private async own(id: string) {
    const behavior = await this.repository.find(id)
    if (behavior?.metadata.teamId !== this.auth.require().teamId) {
      throw new CustomError({ httpCode: 404, message: 'Agent not found' })
    }
  }
}
```

```typescript
export class SaveAgentRequest {
  @isString() @isPresent() id!: string
  @isOptional() @isModel(ReceptionBehavior) values?: ReceptionBehavior
  @isOptional() @isArray() @isString() tools?: string[]
  @isOptional() @isArray() @isModel(BehaviorUserCase) cases?: BehaviorUserCase[]
}

export class CreateAgentRequest {
  @isString() @isPresent() openaiKeyId!: string
  @isModel(ReceptionBehavior) values!: ReceptionBehavior
  @isOptional() @isArray() @isString() tools?: string[]
}

export class VersionRequest {
  @isString() @isPresent() id!: string
  @isString() version!: string // what comes in the path is text
}
```

- **Who answers with it is a phone number**: `channels.connect({ ..., behaviorId })` (see `wabot-connected-channels`). Calls take the version that is published when they start, and end with it.
- **There is no way to publish without passing.** When something goes wrong, `restore` does not depend on the models.
- `test.status` is `running`, `passed`, `failed` (it behaved badly) or `error` (it could not be known: the provider did not answer, the key does not work, a tool has no simulation). Each case has its `conversations`, with `lines`, `failures` and the judge's reason: show them.
- `needsTest` says that it was not tested, or that you changed your cases, the model or the tools since. What is published goes on answering. **A change in the fixed text of `describe()` is not noticed**: run the same cases in your CI (see `wabot-testing`).
- `tests(id, version)` gives every attempt, and `test.usage` the tokens of each one. The user's key pays: one test at a time for each behavior, with three conversations at once.
- The tests are **by text**, with the model of the calls. The voice, the noise and the interruptions are tried by talking: `testCall` needs a `@webVoice` in the controller of that mindset, and does not run real tools either.
- `CurrentBehavior` can be injected in the controller too: `isTest` says that somebody is trying a version, `id` and `version` which one it is.
- They are lower risk, not zero: **what can never happen goes in a tool that is off, or in a check inside the tool.**

## Testing

```typescript
const harness = createChatBotHarness({
  mindset: AssistantMindset,
  register: [
    [AssistantRepository, { findOrThrow: async () => assistant }],
    [CurrentChannel, { require: () => ({ metadata: { teamId: 't1', assistantId: 'a1' } }) }],
  ],
})
await harness.offeredTools() // what the model is sent: without what is off
harness.tools() // everything, on or off
await harness.callTool('cancelOrder') // '{"error":"TOOL_NOT_ALLOWED",…}' while it is off
```

For a mindset with `behavior`, `createBehaviorTestHarness`. `createConnectedChannelsHarness` tests it with the channel, and `createAgentHarness({ agent, register: [[Specialist, specialist]] })` an agent (see `wabot-testing`).
