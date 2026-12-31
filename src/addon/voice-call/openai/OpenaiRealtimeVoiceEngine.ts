import { singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import type { ILanguageModelUsage } from '@/feature/chat-bot'
import { IToolSchema } from '@/feature/tool'
import {
  IRealtimeFunctionCall,
  IRealtimeVoiceEngine,
  IRealtimeVoiceEngineSession,
  IRealtimeVoiceSessionConfig,
  ITurnDetectionConfig,
  realtimeVoiceEngine,
  VoiceAudioFormat,
} from '@/feature/voice-call'
import { IRealtimeSocket } from './IRealtimeSocket'
import { parseRealtimeEvent, realtimeEventError } from './openaiRealtimeEvents'
import { openaiRealtimeSocket } from './openaiRealtimeWsSocket'

/** Longest wait for the connection: somebody is on the line, hearing nothing. */
const CONNECT_TIMEOUT_MS = 5000
/** Fallback so a missing `session.updated` ack can never hang the call. */
const SESSION_READY_TIMEOUT_MS = 2000
/**
 * End-of-turn silence default. OpenAI's own default is 500 ms, which is snappy
 * but makes the bot cut in the moment the caller pauses mid-sentence on a phone
 * line. 700 ms leaves room to breathe without feeling sluggish; per-call config
 * can raise or lower it.
 */
const DEFAULT_SILENCE_DURATION_MS = 700

/** Maps our codec to the GA Realtime audio format object. */
function audioFormat(format: VoiceAudioFormat) {
  return format === 'pcm16' ? { type: 'audio/pcm', rate: 24000 } : { type: 'audio/pcmu' }
}

/** Builds the server-VAD `turn_detection` object from our tuning config. */
function turnDetection(config?: ITurnDetectionConfig) {
  const detection: Record<string, unknown> = {
    type: 'server_vad',
    silence_duration_ms: config?.silenceMs ?? DEFAULT_SILENCE_DURATION_MS,
  }
  if (config?.threshold !== undefined) detection.threshold = config.threshold
  if (config?.prefixPaddingMs !== undefined) detection.prefix_padding_ms = config.prefixPaddingMs
  return detection
}

function mapTool(tool: IToolSchema) {
  const properties: Record<string, unknown> = {}
  for (const param of tool.parameters) properties[param.name] = param.schema
  return {
    type: 'function' as const,
    name: tool.name,
    description: tool.description,
    parameters: {
      type: 'object',
      properties,
      required: tool.parameters.filter((p) => p.required).map((p) => p.name),
    },
  }
}

@realtimeVoiceEngine({ provider: 'openai' })
@singleton()
export class OpenaiRealtimeVoiceEngine implements IRealtimeVoiceEngine {
  readonly acceptsApiKey = true
  private logger = new Logger('wabot:openai-realtime-voice-engine')

  constructor() {
    if (!process.env.OPENAI_REALTIME_MODEL) return
    this.logger.warn(
      'OPENAI_REALTIME_MODEL is not read any more: say the model in the mindset, in models().realtime',
    )
  }

  async open(config: IRealtimeVoiceSessionConfig): Promise<IRealtimeVoiceEngineSession> {
    const { model } = config
    const apiKey = config.apiKey?.reveal() ?? process.env.OPENAI_API_KEY
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY is not set, and the model does not say the keyId of a user')
    }
    const socket = this.createSocket(model, apiKey)
    const session = new OpenaiRealtimeVoiceEngineSession(socket, config)

    await new Promise<void>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      // Only report the session ready once OpenAI has applied our config
      // (`session.updated`) — creating the greeting response before then makes
      // it render with the default voice instead of the configured one. A short
      // timeout is the safety net so a missing ack can't strand the call.
      const ready = () => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        this.logger.info('realtime voice session opened', { model })
        resolve()
      }
      const fail = (error: Error) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        socket.close()
        reject(error)
      }
      socket.onMessage((raw) => {
        const event = parseRealtimeEvent(raw)
        if (event.type === 'session.updated') ready()
        // Refused (a model or a voice that does not exist): without this, the
        // call would go on with a bot that has no instructions, or in silence.
        if (event.type === 'error') {
          fail(realtimeEventError('OpenAI refused the session', event.error))
        }
      })
      socket.onClose(() => fail(new Error('OpenAI closed the session before it was ready')))
      timer = setTimeout(
        () => fail(new Error(`OpenAI did not answer in ${CONNECT_TIMEOUT_MS / 1000} seconds`)),
        CONNECT_TIMEOUT_MS,
      )
      socket.onOpen(() => {
        if (settled) return
        clearTimeout(timer)
        session.configure()
        timer = setTimeout(ready, SESSION_READY_TIMEOUT_MS)
      })
      socket.onError((error) => fail(error instanceof Error ? error : new Error(String(error))))
    })

    return session
  }

  /** Overridable in tests to inject a fake socket. */
  protected createSocket(model: string, apiKey: string): IRealtimeSocket {
    return openaiRealtimeSocket(model, apiKey)
  }
}

export class OpenaiRealtimeVoiceEngineSession implements IRealtimeVoiceEngineSession {
  private audioListener?: (audioBase64: string) => void
  private textListener?: (delta: string) => void
  private speechStartedListener?: () => void
  private responseDoneListener?: () => void
  private usageListener?: (usage: ILanguageModelUsage) => void
  private functionCallListener?: (call: IRealtimeFunctionCall) => void
  private closeListener?: () => void
  private errorListener?: (error: unknown) => void
  /** True while the model is generating a response. Used to avoid sending a
   * `response.cancel` (barge-in) when there is nothing to cancel, which the API
   * rejects with `response_cancel_not_active`. */
  private responseActive = false
  private cancelling = false
  /** A response asked for while another was active: OpenAI takes one at a time. */
  private queuedResponse?: { instructions?: string }

  constructor(
    private socket: IRealtimeSocket,
    private config: IRealtimeVoiceSessionConfig,
  ) {
    this.socket.onMessage((data) => this.handleMessage(data))
    this.socket.onClose(() => this.closeListener?.())
    this.socket.onError((error) => this.errorListener?.(error))
  }

  /** Sends the initial session configuration (called once the socket is open). */
  configure() {
    const format = audioFormat(this.config.audioFormat)
    const { voice, output = 'audio' } = this.config
    this.socket.send(
      JSON.stringify({
        type: 'session.update',
        session: {
          type: 'realtime',
          instructions: this.config.instructions,
          output_modalities: [output],
          audio: {
            input: { format, turn_detection: turnDetection(this.config.turnDetection) },
            ...(output === 'audio' ? { output: { format, voice } } : {}),
          },
          tools: this.config.tools.map(mapTool),
          tool_choice: this.config.tools.length > 0 ? 'auto' : 'none',
        },
      }),
    )
  }

  appendAudio(audioBase64: string) {
    this.socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: audioBase64 }))
  }

  submitToolResult(callId: string, output: string) {
    this.socket.send(
      JSON.stringify({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: callId, output },
      }),
    )
  }

  createResponse(instructions?: string) {
    if (this.responseActive) {
      this.queuedResponse = { instructions }
      return
    }
    this.socket.send(
      JSON.stringify({ type: 'response.create', response: instructions ? { instructions } : {} }),
    )
  }

  cancelResponse() {
    // No response in flight — nothing to cancel. Skip the send so the API
    // doesn't reject it with `response_cancel_not_active`.
    if (!this.responseActive || this.cancelling) return
    this.cancelling = true
    // The caller is talking: the model answers when they finish.
    this.queuedResponse = undefined
    this.socket.send(JSON.stringify({ type: 'response.cancel' }))
  }

  sendUserText(text: string) {
    this.socket.send(
      JSON.stringify({
        type: 'conversation.item.create',
        item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
      }),
    )
    this.createResponse()
  }

  close() {
    this.socket.close()
  }

  onAudio(listener: (audioBase64: string) => void) {
    this.audioListener = listener
  }
  onText(listener: (delta: string) => void) {
    this.textListener = listener
  }
  onSpeechStarted(listener: () => void) {
    this.speechStartedListener = listener
  }
  onResponseDone(listener: () => void) {
    this.responseDoneListener = listener
  }
  onUsage(listener: (usage: ILanguageModelUsage) => void) {
    this.usageListener = listener
  }
  onFunctionCall(listener: (call: IRealtimeFunctionCall) => void) {
    this.functionCallListener = listener
  }
  onClose(listener: () => void) {
    this.closeListener = listener
  }
  onError(listener: (error: unknown) => void) {
    this.errorListener = listener
  }

  private usageOf(usage: Record<string, any>): ILanguageModelUsage {
    return {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadTokens: usage.input_token_details?.cached_tokens || undefined,
      provider: 'openai',
      model: this.config.model,
    }
  }

  private sendQueuedResponse() {
    const queued = this.queuedResponse
    this.queuedResponse = undefined
    if (queued) this.createResponse(queued.instructions)
  }

  private handleMessage(raw: string) {
    let msg: Record<string, any>
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }

    switch (msg.type) {
      case 'input_audio_buffer.speech_started':
        this.speechStartedListener?.()
        break
      // A response is now generating — barge-in may cancel it from here on.
      case 'response.created':
        this.responseActive = true
        this.cancelling = false
        break
      // Audio chunk event name varies across API versions; handle both. What was
      // on its way when the caller interrupted is not for them to hear.
      case 'response.audio.delta':
      case 'response.output_audio.delta':
        if (typeof msg.delta === 'string' && !this.cancelling) this.audioListener?.(msg.delta)
        break
      case 'response.output_text.delta':
        if (typeof msg.delta === 'string' && !this.cancelling) this.textListener?.(msg.delta)
        break
      case 'response.function_call_arguments.done':
        this.functionCallListener?.({
          callId: msg.call_id,
          name: msg.name,
          arguments: typeof msg.arguments === 'string' ? msg.arguments : '',
        })
        break
      // Fires for every finished response (completed/cancelled/failed) — used to
      // close the opening-greeting window so normal barge-in can resume.
      case 'response.done':
        this.responseActive = false
        this.cancelling = false
        if (msg.response?.usage) this.usageListener?.(this.usageOf(msg.response.usage))
        // Without this, a bot that says nothing (no credit left) leaves no trace.
        if (msg.response?.status === 'failed') {
          this.errorListener?.(
            realtimeEventError('The bot could not speak', msg.response.status_details?.error),
          )
        }
        this.responseDoneListener?.()
        this.sendQueuedResponse()
        break
      case 'error':
        // Ours crossed with one the model started: ask again when that one ends.
        if (msg.error?.code === 'conversation_already_has_active_response') {
          this.responseActive = true
          this.queuedResponse ??= {}
          break
        }
        this.errorListener?.(msg.error ?? msg)
        break
    }
  }
}
