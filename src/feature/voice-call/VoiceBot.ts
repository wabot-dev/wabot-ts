import { injectable } from '@/core/injection'
import { MindsetOperator } from '@/feature/mindset'
import { CallVoices } from './CallVoices'
import { IVoiceCall } from './IIncomingVoiceCall'
import { ITurnDetectionConfig } from './IRealtimeVoiceEngine'
import { IVoiceMediaStream } from './IVoiceMediaStream'
import { RealtimeVoiceEngine } from './RealtimeVoiceEngine'
import { RealtimeVoiceSession } from './RealtimeVoiceSession'
import { CallRecorder, ICallRecordingOptions } from './recording'

export interface IVoiceAnswerOptions {
  /** Instruction for the bot's opening line when the call connects. */
  greeting?: string
  /** Another voice of whoever speaks, instead of the one in `models().realtime`. */
  voice?: string
  /** Tune how long the bot waits for the caller to finish before it replies. */
  turnDetection?: ITurnDetectionConfig
  /**
   * After so many seconds in which nobody speaks, the bot asks if they are still
   * there. If they do not answer, it says goodbye and hangs up. Default 10; with
   * `false`, only the limit of the call ends it.
   */
  silenceSeconds?: number | false
  /**
   * Record the call, to play it with `CallRecordings`. The person is not told:
   * say it in the `greeting`, as the law of many places asks.
   */
  record?: boolean | ICallRecordingOptions
}

/**
 * A voice bot bound to one Mindset — the voice analogue of ChatBot. `@voiceBot`
 * injects one per Mindset into a voice controller; `answer()` bridges the call's
 * media to the realtime engine using that Mindset's prompt + tools.
 */
@injectable()
export class VoiceBot {
  constructor(
    private mindset: MindsetOperator,
    private engine: RealtimeVoiceEngine,
    private voices?: CallVoices,
    private recorder?: CallRecorder,
  ) {}

  async answer(call: IVoiceCall, options: IVoiceAnswerOptions = {}): Promise<RealtimeVoiceSession> {
    const models = await this.mindset.resolveModels('realtime')
    if (models.length === 0) {
      throw new Error(
        "The mindset that answers this call has no 'realtime' in models(), such as " +
          "{ realtime: [{ provider: 'openai', model: 'gpt-realtime-2.1' }] }",
      )
    }
    const instructions = await this.mindset.systemPrompt()
    const tools = await this.mindset.offeredTools()
    return RealtimeVoiceSession.start({
      media: this.mediaOf(call, options.record),
      engine: this.engine,
      voices: this.voices,
      connection: call.connection,
      models,
      instructions,
      tools,
      callFunction: (name, args) => this.mindset.callFunction(name, args),
      voice: options.voice,
      // The one of the channel or of an outbound `initiate({ voice })`: a mindset
      // that chooses its voice keeps it whatever the call comes through.
      defaultVoice: call.voice,
      greeting: options.greeting ?? call.greeting,
      turnDetection: options.turnDetection,
      silenceSeconds: options.silenceSeconds,
    })
  }

  private mediaOf(call: IVoiceCall, record: IVoiceAnswerOptions['record']): IVoiceMediaStream {
    if (!record) return call.media
    if (!this.recorder) throw new Error('This VoiceBot was made without a CallRecorder')
    return this.recorder.record(call, record === true ? {} : record)
  }
}
