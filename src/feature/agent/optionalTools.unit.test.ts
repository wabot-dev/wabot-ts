import assert from 'node:assert/strict'
import test from 'node:test'

import { description } from '@/core/description'
import { container } from '@/core/injection'
import { ChatAdapter } from '@/feature/chat-bot'
import { type IMindset, mindset } from '@/feature/mindset'
import { tools } from '@/feature/tool'
import { createAgentHarness } from '@/testing/agentHarness'
import { createChatBotHarness } from '@/testing/chatBotHarness'
import { MockChatAdapter } from '@/testing/MockChatAdapter'
import { agent, AgentFactory, type IAgent, ToolCatalog } from '.'

/** The record of an agent that a user made, as the app stores it. */
class Specialist {
  constructor(
    readonly instructions: string,
    public tools: string[] = [],
  ) {}
}

@tools()
class KbTools {
  @description('Search the knowledge base.')
  async kbSearch() {
    return 'kb'
  }
}

@tools()
class MailTools {
  constructor(private specialist: Specialist) {}

  @description('Send an email.')
  async sendMail() {
    return `sent by ${this.specialist.instructions}`
  }
}

@agent({ tools: [KbTools], optionalTools: [MailTools], description: 'A specialist.' })
class SpecialistAgent implements IAgent {
  constructor(private specialist: Specialist) {}
  async instructions() {
    return this.specialist.instructions
  }
  async models() {
    return { llm: [{ model: 'mock-model' }] }
  }
  enabledTools() {
    return this.specialist.tools
  }
}

const names = (list: { name: string }[]) => list.map(({ name }) => name)

test.describe('@agent optional tools', () => {
  test('one class serves many agents, each with its own instructions and tools', async () => {
    const adapter = new MockChatAdapter()
    const child = container.createChildContainer()
    child.registerInstance(ChatAdapter, adapter as unknown as ChatAdapter)
    const factory = new AgentFactory(child)
    const session = (specialist: Specialist) =>
      factory.for(SpecialistAgent).registerInstance(Specialist, specialist).session()

    adapter.callTool('sendMail', {}).reply('done')
    const sales = await session(new Specialist('Sales', ['sendMail'])).order('write')
    assert.match(adapter.requests[0].systemPrompt, /Sales/)
    assert.deepEqual(names(adapter.requests[0].tools), ['kbSearch', 'sendMail'])
    assert.equal(sales.calls[0].result, 'sent by Sales')

    adapter.callTool('sendMail', {}).reply('done')
    const legal = await session(new Specialist('Legal')).order('write')
    assert.match(adapter.lastRequest!.systemPrompt, /Legal/)
    assert.deepEqual(names(adapter.lastRequest!.tools), ['kbSearch'])
    assert.equal(legal.calls[0].ok, false)
    assert.match(legal.calls[0].result, /TOOL_NOT_ALLOWED/)
  })

  test('what is on is read again on each turn', async () => {
    const specialist = new Specialist('Sales')
    const harness = createAgentHarness({
      agent: SpecialistAgent,
      register: [[Specialist, specialist]],
    })
    const session = harness.session()
    harness.adapter.reply('one').reply('two')

    await session.order('first')
    specialist.tools = ['sendMail']
    await session.order('second')
    assert.deepEqual(
      harness.adapter.requests.map((request) => names(request.tools)),
      [['kbSearch'], ['kbSearch', 'sendMail']],
    )
  })

  test('the policy of the session still applies: allowing a tool does not turn it on', async () => {
    const offered = async (enabled: string[], restrict: 'allow' | 'deny') => {
      const harness = createAgentHarness({
        agent: SpecialistAgent,
        register: [[Specialist, new Specialist('Sales', enabled)]],
      })
      harness.adapter.reply('ok')
      const builder =
        restrict === 'allow'
          ? harness.for().allowTools([MailTools, KbTools])
          : harness.for().denyTools(['sendMail'])
      await builder.session().order('x')
      return names(harness.adapter.lastRequest!.tools)
    }
    assert.deepEqual(await offered([], 'allow'), ['kbSearch'])
    assert.deepEqual(await offered(['sendMail'], 'allow'), ['kbSearch', 'sendMail'])
    assert.deepEqual(await offered(['sendMail'], 'deny'), ['kbSearch'])
  })

  test('works when a mindset calls the agent', async () => {
    @mindset({ agents: [{ agent: SpecialistAgent, title: 'Expert' }] })
    class DelegatingMindset implements IMindset {
      async describe() {
        return {
          identity: { name: 'T', language: 'english' },
          context: 'c',
          skills: 's',
          limits: 'l',
          workflow: 'w',
        }
      }
      async models() {
        return { llm: [{ model: 'mock-model' }] }
      }
    }
    const harness = createChatBotHarness({
      mindset: DelegatingMindset,
      register: [[Specialist, new Specialist('Sales', ['sendMail'])]],
    })
    assert.equal(harness.tools()[0].title, 'Expert')
    harness.adapter
      .callTool('ask_specialist', { input: 'write to Ann' })
      .callTool('sendMail', {})
      .reply('written')
      .reply('done')
    const { toolCalls } = await harness.send('hi')
    assert.equal(toolCalls[0].result, 'written')
    assert.deepEqual(names(harness.adapter.requests[1].tools), ['kbSearch', 'sendMail'])
  })

  test('ToolCatalog lists the optional tools of an agent', () => {
    const catalog = container.resolve(ToolCatalog)
    assert.deepEqual(names(catalog.options(SpecialistAgent)), ['sendMail'])
    assert.throws(() => catalog.assertOffered(SpecialistAgent, ['kbSearch']), /Not offered/)
  })

  test('refuses optional tools that nobody turns on', () => {
    @agent({ optionalTools: [KbTools] })
    class NobodyChooses implements IAgent {
      async instructions() {
        return 'x'
      }
      async models() {
        return {}
      }
    }
    assert.throws(
      () => createAgentHarness({ agent: NobodyChooses }).session(),
      /NobodyChooses has optional tools but no enabledTools\(\)/,
    )
  })
})
