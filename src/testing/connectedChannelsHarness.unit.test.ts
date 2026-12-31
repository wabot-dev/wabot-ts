import assert from 'node:assert/strict'
import test from 'node:test'

import { twilioVoiceChannel } from '@/addon/voice-call/twilio'
import { kapsoChannel } from '@/addon/chat-controller/whatsapp/kapso'
import { telegramChannel } from '@/addon/chat-controller/telegram'
import { description } from '@/core/description'
import { injectable } from '@/core/injection'
import { chatBot, ChatBot } from '@/feature/chat-bot'
import { chatController, type IReceivedMessage } from '@/feature/chat-controller'
import { connectable, CurrentChannel } from '@/feature/connected-channel'
import { type IMindset, type IMindsetDescription, mindset } from '@/feature/mindset'
import { tools } from '@/feature/tool'
import { type IVoiceCall, VoiceBot, voiceBot, voiceController } from '@/feature/voice-call'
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

const VOICE = { provider: 'elevenlabs', model: 'flash', voice: 'lucia' }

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
    return {
      llm: [{ model: 'mock-model' }],
      realtime: [{ model: 'mock-voice', keyId: 'k1', voice: VOICE }],
    }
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

@voiceController()
class LineController {
  constructor(@voiceBot(DeskMindset) private bot: VoiceBot) {}

  @connectable({ name: 'line', channels: [twilioVoiceChannel()] })
  async onCall(call: IVoiceCall) {
    if (call.connection.from === '+1666') throw new Error('not you')
    const { record } = call.connection.metadata ?? {}
    await this.bot.answer(call, { greeting: 'Say hello', record: record === 'yes' })
  }
}

test.describe('ConnectedChannelsHarness, with calls', () => {
  const account = { accountSid: `AC${'0'.repeat(32)}`, authToken: 'any' }
  const line = (number: string, replaceCurrent = false) => ({
    to: 'line',
    kind: 'twilio',
    name: 'Reception',
    config: { ...account, number },
    metadata: { desk: 'north' },
    replaceCurrent,
  })

  test('offers numbers, and asks before replacing what one does', async () => {
    const harness = createConnectedChannelsHarness({ controller: LineController })
    const { channels } = harness
    harness.offer([
      { value: '+15550000001' },
      { value: '+15550000002', label: 'Shop', inUse: 'the shop' },
    ])
    await channels.connect(line('+15550000001'))
    assert.deepEqual(await channels.choices('line', 'twilio', account), [
      { value: '+15550000001', label: '+15550000001', connected: true },
      { value: '+15550000002', label: 'Shop', connected: false, inUse: 'the shop' },
    ])
    await assert.rejects(channels.connect(line('+15550000001')), /already connected/)
    await assert.rejects(channels.connect(line('+15550000002')), /answers with the shop/)
    assert.equal((await channels.connect(line('+15550000002', true))).status, 'active')
  })

  test('call says what the model is opened with', async () => {
    const harness = createConnectedChannelsHarness({ controller: LineController })
    const channel = await harness.channels.connect(line('+15550000003'))
    const call = await harness.call(channel, { from: '+573001112233' })
    assert.deepEqual([call?.session?.model, call?.session?.keyId], ['mock-voice', 'k1'])
    assert.deepEqual(call?.voice, VOICE)
    assert.match(call!.session!.instructions, /Reception/)
    assert.ok(call!.session!.tools.some(({ name }) => name === 'whichDesk'))
    assert.equal(call?.greeting, 'Say hello')
    assert.equal(call?.record, undefined)
    const recorded = await harness.channels.connect({
      ...line('+15550000004'),
      metadata: { desk: 'south', record: 'yes' },
    })
    assert.deepEqual((await harness.call(recorded))?.record, {})
    await assert.rejects(harness.call(channel, { from: '+1666' }), /not you/)
    await assert.rejects(harness.receive(channel, 'hello'), /is for calls: use call\(\)/)

    await harness.channels.pause(channel.id)
    assert.equal(await harness.call(channel), undefined)
  })
})
