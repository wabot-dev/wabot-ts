import assert from 'node:assert/strict'
import test from 'node:test'

import { kapsoChannel } from '@/addon/chat-controller/whatsapp/kapso'
import { telegramChannel } from '@/addon/chat-controller/telegram'
import { description } from '@/core/description'
import { injectable } from '@/core/injection'
import { chatBot, ChatBot } from '@/feature/chat-bot'
import { chatController, type IReceivedMessage } from '@/feature/chat-controller'
import { connectable, CurrentChannel } from '@/feature/connected-channel'
import { type IMindset, type IMindsetDescription, mindset } from '@/feature/mindset'
import { tools } from '@/feature/tool'
import { createConnectedChannelsHarness } from './connectedChannelsHarness'

@injectable()
@tools()
class DeskTools {
  constructor(private current: CurrentChannel) {}

  @description('Which desk this is')
  async whichDesk(): Promise<string> {
    return this.current.require().metadata.desk
  }
}

@injectable()
@mindset({ tools: [DeskTools] })
class DeskMindset implements IMindset {
  constructor(private current: CurrentChannel) {}
  async describe(): Promise<IMindsetDescription> {
    return {
      identity: { name: this.current.require().name, language: 'english' },
      context: '',
      skills: '',
      limits: '',
      workflow: '',
    }
  }
  async models() {
    return { llm: [{ model: 'mock-model' }] }
  }
}

@chatController()
class DeskController {
  constructor(@chatBot(DeskMindset) private bot: ChatBot) {}

  @connectable({ name: 'desk', channels: [telegramChannel(), kapsoChannel({ apiKey: 'ours' })] })
  async onMessage(ctx: IReceivedMessage) {
    await this.bot.sendMessage(ctx.message, async (reply) => {
      await ctx.reply(reply)
    })
  }
}

test.describe('ConnectedChannelsHarness', () => {
  const harness = createConnectedChannelsHarness({ controller: DeskController })
  const connect = (botToken: string, desk = 'north') =>
    harness.channels.connect({
      to: 'desk',
      kind: 'telegram',
      name: `The ${desk} desk`,
      config: { botToken },
      metadata: { desk },
    })

  test('runs a message through the bot, which knows the channel', async () => {
    const [north, south] = [await connect('n'), await connect('s', 'south')]
    harness.adapter.callTool('whichDesk', {}).reply('You are at the south desk')
    const turn = await harness.receive(south, 'hello')
    assert.deepEqual(
      turn.replies.map(({ text }) => text),
      ['You are at the south desk'],
    )
    assert.equal(turn.toolCalls[0].name, 'whichDesk')
    assert.match(String(turn.toolCalls[0].result), /south/)
    assert.match(harness.adapter.requests.at(-1)!.systemPrompt, /The south desk/)

    // Another channel is another conversation, with the same person.
    harness.adapter.reply('Hi')
    await harness.receive(north, 'hello')
    assert.equal(harness.adapter.requests.at(-1)!.prevItems.length, 1)

    harness.adapter.reply('Hi again').reply('Hi, Bob')
    assert.equal((await harness.receive(north, 'hello')).replies[0].text, 'Hi again')
    assert.equal(harness.adapter.requests.at(-1)!.prevItems.length, 3)
    await harness.receive(north, 'hello', { from: 'bob' })
    assert.equal(harness.adapter.requests.at(-1)!.prevItems.length, 1)
  })

  test('validates as the real kinds, and each credential is an account', async () => {
    await assert.rejects(connect(''), /not valid: botToken/)
    const channel = await connect('one')
    await assert.rejects(connect('one'), /already connected/)
    await harness.channels.configure(channel.id, { botToken: 'renewed' })
    await assert.rejects(connect('renewed'), /already connected/)

    const [, kapso] = harness.channels.options('desk')
    assert.deepEqual(Object.keys(kapso.schema.properties), ['phoneNumberId'])
  })

  test('refuse makes the provider say no', async () => {
    harness.refuse('That token was revoked')
    await assert.rejects(connect('refused'), /revoked/)

    const channel = await connect('later')
    const to = { id: 'ann', chatType: 'PRIVATE', channelName: 'x', channelId: channel.id } as const
    harness.refuse('That token was revoked')
    await assert.rejects(harness.channels.send(to, { text: 'news' }), /revoked/)
    const failing = await harness.repository.findOrThrow(channel.id)
    assert.deepEqual([failing.status, failing.lastError], ['failing', 'That token was revoked'])

    await harness.channels.send(to, { text: 'news' })
    assert.deepEqual(harness.sent.at(-1), {
      channelId: channel.id,
      to,
      message: { text: 'news' },
    })
  })

  test('a paused channel does not answer', async () => {
    const channel = await connect('paused')
    await harness.channels.pause(channel.id)
    assert.deepEqual((await harness.receive(channel, 'hello')).replies, [])
  })
})
