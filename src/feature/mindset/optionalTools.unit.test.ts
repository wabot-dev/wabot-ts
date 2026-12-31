import assert from 'node:assert/strict'
import test from 'node:test'

import { description } from '@/core/description'
import { container } from '@/core/injection'
import { agent, type IAgent, ToolCatalog } from '@/feature/agent'
import { toolOptions, tools } from '@/feature/tool'
import { type IMindset, MindsetCache } from '@/feature/mindset'
import { createChatBotHarness } from '@/testing/chatBotHarness'
import { mindset } from './metadata'

@tools()
class HelpTools {
  @description('Say how to use the assistant.')
  async help() {
    return 'help'
  }
}

@tools()
class OrderTools {
  @description('Search the orders of the customer.')
  @toolOptions({ title: 'Look up orders', readOnly: true })
  async searchOrders() {
    return 'order 7'
  }

  @description('Cancel an order.')
  async cancelOrder() {
    return 'cancelled'
  }
}

@tools()
class OtherOrderTools {
  @description('Another search with the same name.')
  async searchOrders() {
    return 'other'
  }
}

class TestAgent implements IAgent {
  async instructions() {
    return 'You answer about bills.'
  }
  async models() {
    return { llm: [{ model: 'mock-model' }] }
  }
}

@agent({ description: 'Knows about bills.', title: 'Billing expert' })
class BillingAgent extends TestAgent {}

@agent({ description: 'Always there.' })
class CoreAgent extends TestAgent {}

/** The record of an assistant that a user made, as the app stores it. */
class Assistant {
  constructor(
    readonly id: string,
    public tools: string[],
  ) {}
}

class TestMindset implements IMindset {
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

@mindset({
  tools: [HelpTools],
  optionalTools: [OrderTools],
  agents: [CoreAgent],
  optionalAgents: [BillingAgent],
})
class AssistantMindset extends TestMindset {
  constructor(private assistant: Assistant) {
    super()
  }
  async enabledTools() {
    return this.assistant.tools
  }
}

const harnessFor = (...enabled: string[]) =>
  createChatBotHarness({
    mindset: AssistantMindset,
    register: [[Assistant, new Assistant('a1', enabled)]],
  })

const names = (list: { name: string }[]) => list.map(({ name }) => name)

test.describe('@mindset optional tools', () => {
  test('the model sees what is always on and what was turned on', async () => {
    const none = harnessFor()
    none.adapter.reply('hi')
    await none.send('hello')
    assert.deepEqual(names(none.adapter.lastRequest!.tools), ['help', 'ask_core'])

    const some = harnessFor('searchOrders', 'ask_billing')
    some.adapter.reply('hi')
    await some.send('hello')
    assert.deepEqual(names(some.adapter.lastRequest!.tools), [
      'help',
      'searchOrders',
      'ask_core',
      'ask_billing',
    ])
    assert.deepEqual(await some.offeredTools(), some.adapter.lastRequest!.tools)
  })

  test('a tool or agent that is off does not run, even if the model calls it', async () => {
    const harness = harnessFor('searchOrders')
    harness.adapter
      .callTool('cancelOrder', {})
      .callTool('ask_billing', { input: 'hi' })
      .callTool('searchOrders', {})
      .reply('done')
    const { toolCalls } = await harness.send('cancel it')

    assert.match(toolCalls[0].result!, /TOOL_NOT_ALLOWED/)
    assert.match(toolCalls[1].result!, /TOOL_NOT_ALLOWED/)
    assert.equal(toolCalls[2].result, 'order 7')
  })

  test('a name that is not offered is ignored', async () => {
    const harness = harnessFor('removedTool', 'searchOrders')
    assert.deepEqual(names(await harness.offeredTools()), ['help', 'searchOrders', 'ask_core'])
  })

  test('tools() lists them all, whatever is on', () => {
    assert.deepEqual(names(harnessFor().tools()), [
      'help',
      'searchOrders',
      'cancelOrder',
      'ask_core',
      'ask_billing',
    ])
  })

  test('what is on is cached per cacheKey(), and read again once invalidated', async () => {
    @mindset({ optionalTools: [OrderTools], cache: true })
    class CachedMindset extends TestMindset {
      constructor(private assistant: Assistant) {
        super()
      }
      cacheKey() {
        return this.assistant.id
      }
      enabledTools() {
        return this.assistant.tools
      }
    }
    const offered = async (assistant: Assistant) =>
      names(
        await createChatBotHarness({
          mindset: CachedMindset,
          register: [[Assistant, assistant]],
        }).offeredTools(),
      )

    const ann = new Assistant('ann', ['searchOrders'])
    const bob = new Assistant('bob', ['cancelOrder'])
    assert.deepEqual(await offered(ann), ['searchOrders'])
    assert.deepEqual(await offered(bob), ['cancelOrder'])

    ann.tools = []
    assert.deepEqual(await offered(ann), ['searchOrders'])
    container.resolve(MindsetCache).invalidate(CachedMindset, 'ann')
    assert.deepEqual(await offered(ann), [])
  })

  test('refuses what could never work, or would not do what it seems', () => {
    @mindset({ optionalTools: [OrderTools] })
    class NobodyChooses extends TestMindset {}
    assert.throws(
      () => createChatBotHarness({ mindset: NobodyChooses }),
      /NobodyChooses has optional tools but no enabledTools\(\)/,
    )

    @mindset({ tools: [OrderTools] })
    class NothingToChoose extends TestMindset {
      enabledTools() {
        return []
      }
    }
    assert.throws(
      () => createChatBotHarness({ mindset: NothingToChoose }),
      /NothingToChoose has enabledTools\(\) but no optionalTools/,
    )

    @mindset({ tools: [OrderTools], optionalTools: [OrderTools] })
    class InBoth extends NothingToChoose {}
    assert.throws(
      () => createChatBotHarness({ mindset: InBoth }),
      /OrderTools is in `tools` and in `optionalTools`/,
    )
  })

  test('two tools with one name are refused before anybody turns them on', () => {
    @mindset({ tools: [OrderTools], optionalTools: [OtherOrderTools] })
    class Clash extends TestMindset {
      enabledTools() {
        return []
      }
    }
    assert.throws(() => createChatBotHarness({ mindset: Clash }), /Duplicate tool name/)
  })
})

test.describe('ToolCatalog', () => {
  const catalog = () => container.resolve(ToolCatalog)

  test('lists what may be turned on, and nothing else', () => {
    assert.deepEqual(catalog().options(AssistantMindset), [
      {
        name: 'searchOrders',
        title: 'Look up orders',
        description: 'Search the orders of the customer.',
        kind: 'tool',
        hints: { readOnly: true },
      },
      {
        name: 'cancelOrder',
        title: 'cancelOrder',
        description: 'Cancel an order.',
        kind: 'tool',
      },
      {
        name: 'ask_billing',
        title: 'Billing expert',
        description: 'Knows about bills.',
        kind: 'agent',
      },
    ])
  })

  test('assertOffered refuses the rest with a 400', () => {
    catalog().assertOffered(AssistantMindset, [])
    catalog().assertOffered(AssistantMindset, ['searchOrders', 'ask_billing'])
    assert.throws(
      () => catalog().assertOffered(AssistantMindset, ['searchOrders', 'help', 'dropTables']),
      (error: any) => {
        assert.equal(error.httpCode, 400)
        assert.equal(error.code, 'TOOL_NOT_OFFERED')
        assert.deepEqual(error.info, { names: ['help', 'dropTables'] })
        return true
      },
    )
  })

  test('a class that is neither a mindset nor an agent is an error', () => {
    assert.throws(() => catalog().options(Assistant as any), /Assistant has no @mindset or @agent/)
  })
})
