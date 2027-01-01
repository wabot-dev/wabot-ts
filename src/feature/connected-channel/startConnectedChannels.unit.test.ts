import '@/addon/connected-channel'
import assert from 'node:assert/strict'
import test from 'node:test'

import { container } from '@/core/injection'
import { chatController } from '@/feature/chat-controller'
import { ExpressProvider } from '@/feature/express'
import { useMemoryRepositories, waitUntil } from '@/testing'
import { connectable } from './@connectable'
import { ConnectedChannel } from './ConnectedChannel'
import { ConnectedChannelRepository } from './ConnectedChannelRepository'
import { ChannelReceiver } from './ChannelReceiver'
import { ConnectableMetadataStore } from './ConnectableMetadataStore'
import { IChannelKind, IVoiceChannelKind } from './IChannelKind'
import { startConnectedChannels } from './startConnectedChannels'

useMemoryRepositories()

class NoConfig {}

const kind: IChannelKind = {
  kind: 'owl',
  title: 'Owl',
  config: NoConfig,
  verify: async () => ({ externalId: '1', label: 'Owl' }),
  receive: () => [],
  send: async () => {},
  poll: () => ({ connect: async () => {}, disconnect: async () => {} }),
}

const stored = (data: Partial<ConnectedChannel['data']>) =>
  new ConnectedChannel({
    to: 'attic',
    kind: 'owl',
    name: 'Owl',
    key: 'k',
    externalId: '1',
    label: 'Owl',
    config: {},
    secrets: {},
    webhookSecret: 'x',
    status: 'active',
    ...data,
  })

test('does nothing in an app without @connectable', () => {
  assert.equal(startConnectedChannels(), null)
})

test('polls for the channels that receive so here, and never moves the others', async (t) => {
  @chatController()
  class AtticController {
    @connectable({ name: 'attic', channels: [kind] })
    async onMessage() {}
  }
  assert.ok(AtticController)
  delete process.env.WABOT_PUBLIC_URL
  delete process.env.MCP_TEAMS_URL

  const repository = container.resolve(ConnectedChannelRepository)
  const polling = stored({ receivesAt: 'polling' })
  const elsewhere = stored({ receivesAt: 'https://production.test' })
  const forgotten = stored({ kind: 'raven', receivesAt: 'polling' })
  for (const channel of [polling, elsewhere, forgotten]) await repository.create(channel)

  t.mock.method(container.resolve(ExpressProvider), 'listen', () => {})
  const startPolling = t.mock.method(
    container.resolve(ChannelReceiver),
    'startPolling',
    async () => {},
  )
  const stop = startConnectedChannels()
  await waitUntil(async () => startPolling.mock.callCount() > 0, 2000, 5)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(
    startPolling.mock.calls.map(({ arguments: [channel] }: any) => channel.id),
    [polling.id],
  )
  const { receivesAt } = await repository.findOrThrow(elsewhere.id)
  assert.equal(receivesAt, 'https://production.test')
  await stop!()
})

test('refuses a @connectable in a class that is no controller', () => {
  class Loose {
    @connectable({ name: 'loose', channels: [kind] })
    async onMessage() {}
  }
  assert.ok(Loose)
  assert.throws(() => startConnectedChannels(), /Loose, which has no @chatController\(\)/)
})

test('asks a @voiceController for the calls', () => {
  const store = container.resolve(ConnectableMetadataStore)
  const phone = { ...kind, answer: () => {}, decline: () => {}, connect: () => {} }
  const others = store.getAll()
  @chatController()
  class Wrong {
    @connectable({ name: 'wrong', channels: [phone as unknown as IVoiceChannelKind] })
    async onCall() {}
  }
  const [wrong] = store.getAll().slice(others.length)
  assert.equal(wrong.controllerConstructor, Wrong)
  store.getAll = () => [wrong]
  assert.throws(() => startConnectedChannels(), /Wrong, which has no @voiceController\(\)/)
})
