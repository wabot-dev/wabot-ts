import { singleton } from '@/core/injection'
import { Secret } from '@/core/secrets'
import {
  audioSpeechSynthesizer,
  IAudioSpeechSynthesizer,
  IAudioSynthesizeReq,
  IAudioSynthesizeRes,
  ISpeechStreamReq,
  IVoiceOption,
} from '@/feature/chat-bot'
import { audioOf, speechRequest } from './speechRequest'

const API = 'https://api.elevenlabs.io'
/** Enough for any account that a person chooses from: 1000 voices. */
const MAX_PAGES = 10

/**
 * The voices of ElevenLabs (`provider: 'elevenlabs'`), for calls and for the
 * replies to voice notes. With `ELEVENLABS_API_KEY`, or the keys of users.
 */
@audioSpeechSynthesizer({ provider: 'elevenlabs' })
@singleton()
export class ElevenLabsSpeechSynthesizer implements IAudioSpeechSynthesizer {
  readonly acceptsApiKey = true

  async synthesize(req: IAudioSynthesizeReq): Promise<IAudioSynthesizeRes> {
    const { model, voice, text, format = 'mp3', speed, apiKey } = req
    if (!voice) throw new Error("ElevenLabs needs a 'voice': the id of one of the account")
    if (format !== 'mp3') throw new Error(`From ElevenLabs only mp3 is asked for, not ${format}`)
    const response = await this.say(
      { voice, format: 'mp3_44100_128', apiKey },
      { text, model_id: model, voice_settings: speed === undefined ? undefined : { speed } },
    )
    return {
      audio: Buffer.from(await response.arrayBuffer()),
      format,
      mimeType: 'audio/mpeg',
    }
  }

  async *stream(req: ISpeechStreamReq): AsyncGenerator<Buffer> {
    const { model, voice, text, previousText, audioFormat, apiKey, signal } = req
    // Both are what the call takes: nothing is converted.
    const format = audioFormat === 'pcm16' ? 'pcm_24000' : 'ulaw_8000'
    const body = { text, model_id: model, previous_text: previousText }
    yield* audioOf(await this.say({ voice, format, apiKey, signal }, body, '/stream'))
  }

  async voices({ apiKey }: { apiKey?: Secret } = {}): Promise<IVoiceOption[]> {
    const voices: IVoiceOption[] = []
    let next: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ page_size: '100', include_total_count: 'false' })
      if (next) query.set('next_page_token', next)
      const response = await speechRequest('ElevenLabs', `${API}/v2/voices?${query}`, {
        headers: { 'xi-api-key': keyFor(apiKey) },
      })
      const body: any = await response.json()
      voices.push(...body.voices.map(toOption))
      next = body.has_more ? body.next_page_token : undefined
      if (!next) break
    }
    return voices
  }

  private say(
    request: { voice: string; format: string; apiKey?: Secret; signal?: AbortSignal },
    body: object,
    how: '' | '/stream' = '',
  ): Promise<Response> {
    const { voice, format, apiKey, signal } = request
    const path = `/v1/text-to-speech/${encodeURIComponent(voice)}${how}?output_format=${format}`
    return speechRequest('ElevenLabs', `${API}${path}`, {
      method: 'POST',
      headers: { 'xi-api-key': keyFor(apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  }
}

function keyFor(apiKey: Secret | undefined): string {
  const key = apiKey?.reveal() ?? process.env.ELEVENLABS_API_KEY?.trim()
  if (!key) {
    throw new Error('ELEVENLABS_API_KEY is not set, and the voice does not say the keyId of a user')
  }
  return key
}

function toOption(voice: any): IVoiceOption {
  const languages = new Set<string>(
    [
      voice.labels?.language,
      ...(voice.verified_languages ?? []).map((l: any) => l.language),
    ].filter(Boolean),
  )
  return {
    voice: voice.voice_id,
    name: voice.name ?? voice.voice_id,
    ...(voice.description ? { description: voice.description } : {}),
    ...(languages.size > 0 ? { languages: [...languages] } : {}),
    ...(voice.preview_url ? { previewUrl: voice.preview_url } : {}),
  }
}
