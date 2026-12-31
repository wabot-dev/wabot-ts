import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { singleton } from '@/core/injection'
import { IAudioSpeechSynthesizer } from '@/feature/chat-bot'
import { ElevenLabsSpeechSynthesizer } from './ElevenLabsSpeechSynthesizer'
import { SpeechServer } from './SpeechServer'

// Live: they need ELEVENLABS_API_KEY, and SPEECH_SERVER_URL with SPEECH_SERVER_MODEL
// (http://localhost:8880/v1 and kokoro). Each is skipped without its own.
const { ELEVENLABS_API_KEY, SPEECH_SERVER_URL, SPEECH_SERVER_MODEL = 'kokoro' } = process.env

@singleton()
class LocalVoices extends SpeechServer {
  constructor() {
    super({ url: SPEECH_SERVER_URL ?? 'http://localhost:8880/v1' })
  }
}

const providers: [string, string | undefined, string, () => IAudioSpeechSynthesizer][] = [
  ['ElevenLabs', ELEVENLABS_API_KEY, 'eleven_flash_v2_5', () => new ElevenLabsSpeechSynthesizer()],
  ['a speech server', SPEECH_SERVER_URL, SPEECH_SERVER_MODEL, () => new LocalVoices()],
]

for (const [name, configured, model, create] of providers) {
  describe(`${name} (live)`, { skip: configured ? false : 'not configured' }, () => {
    test('lists its voices and says a sentence for a phone and for a page', async () => {
      const synthesizer = create()
      const [{ voice }] = await synthesizer.voices!({})
      const text = 'Tenemos cita el martes a las diez de la mañana.'
      for (const [audioFormat, bytesPerSecond] of [
        ['g711_ulaw', 8000],
        ['pcm16', 48_000],
      ] as const) {
        let bytes = 0
        for await (const audio of synthesizer.stream!({ model, voice, text, audioFormat })) {
          bytes += audio.length
        }
        // At another rate or format it would last half or double, at least.
        const seconds = bytes / bytesPerSecond
        assert.ok(seconds > 1.5 && seconds < 6, `${audioFormat}: ${seconds} seconds`)
      }
    })
  })
}
