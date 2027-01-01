import { Secret } from '@/core/secrets'
import {
  AudioResponseFormat,
  IAudioSpeechSynthesizer,
  IAudioSynthesizeReq,
  IAudioSynthesizeRes,
  ISpeechStreamReq,
  IVoiceOption,
} from '@/feature/chat-bot'
import { PhoneAudio } from '@/feature/voice-call/PhoneAudio'
import { audioOf, speechRequest } from './speechRequest'

export interface ISpeechServerOptions {
  /** Its address up to `/v1`, as the clients of OpenAI take it: `http://localhost:8880/v1`. */
  url: string
  /** If it asks for one. */
  apiKey?: string
}

const MIME: Record<AudioResponseFormat, string> = {
  mp3: 'audio/mpeg',
  opus: 'audio/ogg',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  pcm: 'audio/pcm',
}

/**
 * A server with the speech API of OpenAI (`/audio/speech`). It is how open source
 * voices are served, on a machine of your own or rented: Kokoro, Qwen3-TTS…
 *
 * @example
 * ```ts
 * @audioSpeechSynthesizer({ provider: 'kokoro' })
 * @singleton()
 * export class KokoroVoices extends SpeechServer {
 *   constructor(env: Env) {
 *     super({ url: env.requireString('KOKORO_URL') })
 *   }
 * }
 * ```
 */
export abstract class SpeechServer implements IAudioSpeechSynthesizer {
  readonly acceptsApiKey: boolean = true
  private url: string

  constructor(private options: ISpeechServerOptions) {
    this.url = options.url.replace(/\/+$/, '')
  }

  async synthesize(req: IAudioSynthesizeReq): Promise<IAudioSynthesizeRes> {
    const { model, voice, text, format = 'mp3', speed, apiKey } = req
    const response = await this.say(
      { model, voice, input: text, response_format: format, speed },
      apiKey,
    )
    return { audio: Buffer.from(await response.arrayBuffer()), format, mimeType: MIME[format] }
  }

  async *stream(req: ISpeechStreamReq): AsyncGenerator<Buffer> {
    const { model, voice, text, audioFormat, apiKey, signal } = req
    const response = await this.say(
      { model, voice, input: text, response_format: 'pcm', stream_format: 'audio' },
      apiKey,
      signal,
    )
    this.checkAudio(response)
    if (audioFormat === 'pcm16') return yield* audioOf(response)
    const phone = new PhoneAudio()
    for await (const audio of audioOf(response)) yield phone.encode(audio)
  }

  /** Not part of the API of OpenAI, but Kokoro-FastAPI and vLLM-Omni have it. */
  async voices({ apiKey }: { apiKey?: Secret } = {}): Promise<IVoiceOption[]> {
    const response = await speechRequest(this.constructor.name, `${this.url}/audio/voices`, {
      headers: this.headers(apiKey),
    })
    const { voices }: any = await response.json()
    return voices.map((voice: any) =>
      typeof voice === 'string'
        ? { voice, name: voice }
        : { voice: voice.id, name: voice.name ?? voice.id },
    )
  }

  private say(body: object, apiKey?: Secret, signal?: AbortSignal): Promise<Response> {
    return speechRequest(this.constructor.name, `${this.url}/audio/speech`, {
      method: 'POST',
      headers: { ...this.headers(apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  }

  private headers(apiKey?: Secret): Record<string, string> {
    const key = apiKey?.reveal() ?? this.options.apiKey
    return key ? { Authorization: `Bearer ${key}` } : {}
  }

  /** Any other audio would be heard too fast, too slow or as noise. vLLM-Omni says what it sends. */
  private checkAudio({ headers }: Response): void {
    const rate = headers.get('x-audio-sample-rate') ?? '24000'
    const channels = headers.get('x-audio-channels') ?? '1'
    if (rate !== '24000' || channels !== '1') {
      throw new Error(
        `${this.constructor.name} gives audio at ${rate} Hz with ${channels} channel(s), ` +
          'and calls need it at 24000 Hz with one',
      )
    }
  }
}
