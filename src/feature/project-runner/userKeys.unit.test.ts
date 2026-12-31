import assert from 'node:assert/strict'
import test, { after } from 'node:test'

import { anthropicKey, openaiKey } from '@/addon/provider-key'
import { container } from '@/core/injection'
import { ProviderKeyKindStore } from '@/feature/provider-key'
import { ProjectRunner } from './ProjectRunner'

const VARIABLES = ['OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_API_KEY']
const previous = VARIABLES.map((name) => [name, process.env[name]] as const)
for (const name of VARIABLES) delete process.env[name]
after(() => {
  for (const [name, value] of previous) if (value !== undefined) process.env[name] = value
})

async function loaded() {
  const runner = new ProjectRunner() as any
  const names = async (method: string) => (await runner[method]()).map(({ name }: any) => name)
  return {
    chat: await names('resolveDefaultChatAdapters'),
    audio: await names('resolveDefaultAudioAdapters'),
    voice: await names('resolveDefaultVoiceEngines'),
  }
}

test('userKeys loads its provider without a key of the app, which keeps the default', async () => {
  assert.deepEqual(await loaded(), { chat: [], audio: [], voice: [] })

  process.env.ANTHROPIC_API_KEY = 'sk-app'
  assert.deepEqual((await loaded()).chat, ['AnthropicChatAdapter'])

  container.resolve(ProviderKeyKindStore).save(class Bot {}, [openaiKey(), anthropicKey()])
  assert.deepEqual(await loaded(), {
    // OpenAI goes first by itself: here it would take the models without a provider.
    chat: ['AnthropicChatAdapter', 'OpenaiChatAdapter'],
    audio: ['OpenaiAudioTranscriber', 'OpenaiAudioSpeechSynthesizer'],
    voice: ['OpenaiRealtimeVoiceEngine'],
  })
})
