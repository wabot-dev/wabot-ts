import {
  audioTranscriber,
  IAudioTranscribeReq,
  IAudioTranscribeRes,
  IAudioTranscriber,
} from '@/feature/chat-bot'
import { singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import { toFile } from 'openai'
import { OpenaiClients } from './OpenaiClients'

@audioTranscriber({ provider: 'openai' })
@singleton()
export class OpenaiAudioTranscriber implements IAudioTranscriber {
  readonly acceptsApiKey = true
  private clients = new OpenaiClients()
  private logger = new Logger('wabot:openai-audio-transcriber')

  private readonly extensionByMimeType: Record<string, string> = {
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/ogg': 'ogg',
    'audio/opus': 'ogg',
    'audio/webm': 'webm',
    'audio/mp4': 'mp4',
    'audio/m4a': 'm4a',
  }

  async transcribe(req: IAudioTranscribeReq): Promise<IAudioTranscribeRes> {
    try {
      const file = await this.createAudioFile(req)
      const response = await this.clients.get(req.apiKey).audio.transcriptions.create({
        model: req.model,
        file,
        response_format: 'text',
      })

      const text = typeof response === 'string' ? response : ''
      this.logger.info('audio transcribed', { textLength: text.length })
      return { text }
    } catch (error) {
      this.logger.error(
        'failed to transcribe audio',
        error instanceof Error ? { message: error.message } : { error },
      )
      throw new Error(
        `Audio transcription failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        { cause: error },
      )
    }
  }

  private async createAudioFile(req: IAudioTranscribeReq): Promise<File> {
    const filename = this.resolveFilename(req)
    const mimeType = this.resolveMimeType(req)
    return toFile(req.audio, filename, mimeType ? { type: mimeType } : undefined)
  }

  private resolveFilename(req: IAudioTranscribeReq): string {
    if (req.filename) return req.filename
    const extension = req.mimeType ? this.extensionByMimeType[req.mimeType] : undefined
    return `audio.${extension ?? 'wav'}`
  }

  private resolveMimeType(req: IAudioTranscribeReq): string | undefined {
    if (req.mimeType) return req.mimeType
    const extension = req.filename ? this.getExtension(req.filename) : undefined
    if (extension === 'mp3') return 'audio/mpeg'
    if (extension === 'wav') return 'audio/wav'
    if (extension === 'ogg') return 'audio/ogg'
    return undefined
  }

  private getExtension(filename: string): string | undefined {
    const parts = filename.toLowerCase().split('.')
    return parts.length > 1 ? parts.at(-1) : undefined
  }
}
