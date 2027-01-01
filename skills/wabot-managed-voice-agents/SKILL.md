---
name: wabot-managed-voice-agents
description: Use when building an app where a user or administrator sets up a voice agent on their own — connects their OpenAI and Twilio accounts, changes how it answers calls within what the developer allows, and each change must pass tests before it answers anybody. Start here for the whole path (what to install, the bot, the pages, trying it from the panel, recordings, going live, costs) and for the reference of behaviors with versions - @mindset({ behavior }), behaviorTests, simulate, BehaviorUserCase, CurrentBehavior, the Behaviors service (form, create, save, test, publish, restore, testCall, status) and BehaviorRepository. For a bot fixed in the code see wabot-voice.
---

# Voice agents that users manage

The user connects **their** accounts and decides, within what you allow, how the agent answers. The framework keeps their keys sealed, the versions of what they wrote and the tests; you write the bot, its rules, its tests and the pages.

| Piece                                          | Who writes it                  | Reference                  |
| ---------------------------------------------- | ------------------------------ | -------------------------- |
| The bot: `@mindset`, tools, `@voiceController` | You                            | this skill, `wabot-voice`  |
| What can be changed, and the mandatory tests   | You; the user fills it in      | this skill                 |
| The keys of OpenAI or ElevenLabs               | The user connects them         | `wabot-user-keys`          |
| The Twilio number                              | The user connects it           | `wabot-connected-channels` |
| The pages                                      | You: the framework brings none | `wabot-ui`                 |

What the user goes through, and the order of your pages:

```
connect the key ──► write how it answers ──► save: a version ──► test ──► publish ──► connect the number
                              ▲                                    │                 (before or after)
                              └────────── failed: read why ────────┘
```

The key goes first: the tests use it.

## 1. Set up

```bash
npm install openai            # plays the caller and judges in the tests
openssl rand -base64 32       # WABOT_SECRETS_KEY
```

| Variable               | For                                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `WABOT_SECRETS_KEY`    | Seals the keys and tokens of the users. **Lose it, and they must connect everything again**                |
| `WABOT_PUBLIC_URL`     | The https address of the app: Twilio calls it. Not needed to write, test and talk from the panel           |
| `DATABASE_URL`         | The keys, numbers and versions, in production                                                              |
| `WABOT_RECORDINGS_DIR` | Where the audio of the calls is kept: a volume that stays between deploys, or a bucket (see `wabot-voice`) |

Your own `OPENAI_API_KEY` is not needed: each user pays with theirs.

## 2. The bot

One method answers the numbers of all the users, and who talks from the panel:

```typescript
@voiceController()
export class PhoneController {
  constructor(
    @voiceBot(ReceptionMindset) private bot: VoiceBot,
    private behavior: CurrentBehavior<ReceptionBehavior>,
    private current: CurrentChannel,
  ) {}

  @webVoice() // from the panel
  @connectable({
    name: 'phone',
    channels: [twilioVoiceChannel()],
    maxSeconds: 600, // each minute is paid by the user
    unavailable: { text: 'We cannot answer now. Please call later.', language: 'en-US' },
  })
  async onCall(call: IVoiceCall) {
    const { name } = await this.behavior.values()
    const recorded = this.current.channel?.metadata.record === 'yes'
    await this.bot.answer(call, {
      greeting: `Say hello as ${name}${recorded ? ', say that the call is recorded' : ''} and ask how you can help.`,
      record: recorded && { keepDays: 90 },
    })
  }
}
```

`current.channel` is undefined while somebody tries a version from the panel: no number is answering.

## 3. What the user can change, and its tests — `behavior`

```
save ──► version 7 ──► test ──► passed ──► publish ──► answers the new calls
                         └──► failed: it cannot be published
```

It is only for calls (`@voiceBot`): a `@chatBot` with a mindset like this fails at startup. For a chat, keep your own record: `wabot-user-assistants`.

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

**What to put in each place:**

| It is                                                       | Goes in                                                                           |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A rule that no user may change                              | `limits` and `workflow` of `describe()`, and a case that tries to break it        |
| What changes from one customer to another                   | A field of `values`: short, with `@maxLength`, or a choice with `@isIn`           |
| Something to turn on or off                                 | `optionalTools`                                                                   |
| What must never happen (book twice, charge without consent) | A check inside the tool. A sentence in the prompt, or a test, does not prevent it |

## 4. Save, test and publish — `Behaviors`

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
    const { test, needsTest, problem, canPublish, isPublished } = await this.behaviors.status(
      id,
      Number(version),
    )
    return {
      needsTest,
      problem,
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

- **Who answers with it is a phone number**: `channels.connect({ ..., behaviorId })`, below. Calls take the version that is published when they start, and end with it.
- **There is no way to publish without passing.** When something goes wrong, `restore` does not depend on the models.
- `test.status` is `running`, `passed`, `failed` (it behaved badly) or `error` (it could not be known: the provider did not answer, the key does not work, a tool has no simulation). Each case has its `conversations`, with `lines`, `failures` and the judge's reason: show them.
- `needsTest` says that it was not tested, or that you changed your cases, the model or the tools since. What is published goes on answering. **A change in the fixed text of `describe()` is not noticed**: run the same cases in your CI (see `wabot-testing`).
- `problem` says why it cannot be tested now, for example what `models()` throws when the user gave no key: show it instead of the button to test.
- `tests(id, version)` gives every attempt, and `test.usage` the tokens of each one. The user's key pays: one test at a time for each behavior, with three conversations at once.
- The tests are **by text**, with the model of the calls. The voice, the noise and the interruptions are tried by talking: `testCall` needs a `@webVoice` in the controller of that mindset, and does not run real tools either.
- `CurrentBehavior` can be injected in the controller too: `isTest` says that somebody is trying a version, `id` and `version` which one it is.
- They are lower risk, not zero: **what can never happen goes in a tool that is off, or in a check inside the tool.**

## 5. Connect the accounts

`wabot-user-keys` has the endpoints for the keys and `wabot-connected-channels` the ones for the numbers. What joins them with the agent:

```typescript
@injectable()
export class TeamAccounts {
  constructor(
    private keys: ProviderKeys,
    private keyRepository: ProviderKeyRepository,
    private behaviors: Behaviors,
    private behaviorRepository: BehaviorRepository,
    private channels: ConnectedChannels,
  ) {}

  async connectOpenai(teamId: string, key: Secret) {
    const keys = await this.keyRepository.findByMetadata({ teamId })
    const current = keys.find(({ provider }) => provider === 'openai')
    // Another key in its place keeps the id: whoever uses it does not change.
    if (current) return this.keys.replace(current.id, { to: ReceptionMindset, key })
    return this.keys.connect({
      to: ReceptionMindset,
      provider: 'openai',
      key,
      metadata: { teamId },
    })
  }

  /** Another key for an agent that exists: `metadata` has no versions, and it is not tested again. */
  async payWith(behaviorId: string, teamId: string, openaiKeyId: string) {
    await this.behaviors.setMetadata(behaviorId, { teamId, openaiKeyId })
  }

  async connectNumber(teamId: string, config: ITwilioNumber, replaceCurrent = false) {
    const [agent] = await this.behaviorRepository.findByMetadata({ teamId })
    return this.channels.connect({
      to: 'phone',
      kind: 'twilio',
      name: config.number,
      config, // { accountSid, authToken, number }
      behaviorId: agent.id, // who answers it
      metadata: { teamId },
      replaceCurrent, // only after the user confirms it: the number answered something else
    })
  }
}
```

- **The number can be connected before there is a published version.** Until then callers hear `unavailable`: say it on the page.
- Every id that comes from the page (`openaiKeyId`, `behaviorId`, a number) is checked to be of that team before it is used.

## 6. The pages

- **Paint the form from `form(ReceptionMindset)`**: `schema` is JSON Schema (`description` is the label; `enum` a list; `maxLength` the limit), `tools` have a `title` for people and `cases` are the mandatory ones, to show. A new field in the class appears on the page.
- **A test takes minutes**: `test()` answers at once. Ask for `status` every second or two while `test.status` is `running`; the cases arrive as they end.
- **Show the conversation of what failed**, with the reason of the judge: it is how the user knows what to change. Say `skipped` as "does not apply", and `error` as "could not be tested", not as a failure.
- **Turn on "Publish" with `canPublish`**, never with your own rule.
- **Two ways to talk from the page, with `startVoiceCall`** (`wabot-voice`):

| Link                                                | Who answers                        | Tools         |
| --------------------------------------------------- | ---------------------------------- | ------------- |
| `behaviors.testCall(id, version)`                   | That version, published or not     | **Simulated** |
| `webCalls.create({ caller, channelId: number.id })` | What answers that number right now | **Real**      |

- **Translate the errors by `code`.** The messages, `lastError` and `test.error` are in English. The ones that a user can fix: `PROVIDER_KEY_INVALID`, `PROVIDER_KEY_REJECTED`, `PROVIDER_KEY_NOT_VERIFIED`, `CHANNEL_CONFIG_INVALID`, `CHANNEL_REJECTED`, `CHANNEL_NOT_VERIFIED`, `CHANNEL_ALREADY_CONNECTED`, `CHANNEL_IN_USE`, `BEHAVIOR_INVALID`, `BEHAVIOR_CASES_INVALID`, `BEHAVIOR_TEST_RUNNING`, `BEHAVIOR_NOT_PASSED`, `BEHAVIOR_NOT_PUBLISHED`. `callAction` keeps only the message, so translate in the server.
- **What stops working shows in the record**: `status: 'failing'` and `lastError`, in the key and in the number. Offer the fix there: `keys.replace(id, …)`, `channels.configure(id, { authToken })`.
- Guard every page and action (`wabot-auth`), and add `SensitivePageGuard` to the ones with fields for keys (`wabot-ui`). Keys never go through a chat with a model.

## 7. Before it goes live

1. **With a real account**, connect a key, let a version pass, and talk to it from the panel. The tests are by text: the voice and the interruptions are heard only by talking.
2. **Call the number from a phone.** In development, open a tunnel and set its https address in `WABOT_PUBLIC_URL`. Behind a proxy, let WebSockets pass on `/_channels/*` and `/voice/web`.
3. Turn the recording on and listen to a call.
4. Pause the number, call, and hear `unavailable`. Remove it, and check in Twilio that it is as it was.
5. Run the mandatory cases with the real models in your CI, before each deploy (see `wabot-testing`): **nobody notices that you changed the fixed text of `describe()`**, and what is published goes on answering with it.

**Costs, all to the user's accounts:** the minutes of the call in Twilio and in the model, and each test, which is one whole conversation for each case, or several with `repeat`. `test.usage` has the tokens: show them. Limit what one call can last with `maxSeconds`.

**Recordings and privacy:** tell the caller that the call is recorded, in the greeting, and what the law of the country asks. Give a `keepDays`, and a button to delete: `CallRecordings`, in `wabot-voice`. The conversations of the tests are invented; no real caller appears in them.

**Models are retired**: keep their names in one constant. When it changes, each version `needsTest`, and what is published goes on answering with the new one.

## Testing

```typescript
const keys = createProviderKeysHarness() // every key is accepted
const agents = createBehaviorTestHarness({ mindset: ReceptionMindset }) // every case passes
const phones = createConnectedChannelsHarness({ controller: PhoneController })
const api = await createRestHarness({
  controllers: [AgentsController],
  jwt: true,
  register: [
    [ProviderKeys, keys.keys],
    [Behaviors, agents.behaviors],
    [ConnectedChannels, phones.channels],
  ],
})

const values = { name: 'Lola', tone: 'friendly' as const, knowledge: 'Open from 8 to 17.' }
const { id } = await agents.publish({ values })
const channel = await phones.channels.connect({
  to: 'phone',
  kind: 'twilio',
  name: 'Reception',
  config: { accountSid: `AC${'a'.repeat(32)}`, authToken: 'token', number: '+15550000001' },
  behaviorId: id,
})
const call = await phones.call(channel)
call!.session!.instructions // what the model is told in that call

agents.fail('Gives no diagnosis', 'It said that it was the flu') // from now on
```

With the real models, `harness.assertPasses(...)`: see `wabot-testing`.
