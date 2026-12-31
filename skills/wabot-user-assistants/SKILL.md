---
name: wabot-user-assistants
description: Use when the users of a Wabot app create or configure their own assistants, mindsets or agents at run time — name, instructions, which tools and agents they may use — instead of these being fixed in the code. Covers optionalTools / optionalAgents on @mindset and optionalTools on @agent, enabledTools(), ToolCatalog (options for the form, assertOffered to check it), titles for people, one mindset class for many stored assistants with cacheKey() and MindsetCache.invalidate, one agent class for many stored agents with AgentFactory.for(X).registerInstance, an assistant that consults the agents its users made. For voice agents whose changes must pass tests before they answer calls see wabot-managed-voice-agents. For users connecting their own Telegram or WhatsApp see wabot-connected-channels.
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

## 5. When each change must pass tests

For assistants that **answer calls**, the framework can keep the record instead, with `@mindset({ behavior })`: each change is a version, a model calls it as a customer would, and until it passes the tests it answers nobody. See `wabot-managed-voice-agents`. For a chat, use your own record, as above.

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

`createConnectedChannelsHarness` tests it with the channel, and `createAgentHarness({ agent, register: [[Specialist, specialist]] })` an agent (see `wabot-testing`).
