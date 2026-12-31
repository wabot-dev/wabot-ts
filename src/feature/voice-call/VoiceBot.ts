import { injectable } from '@/core/injection'
import { MindsetOperator } from '@/feature/mindset'
import { IVoiceCall } from './IIncomingVoiceCall'
import { ITurnDetectionConfig } from './IRealtimeVoiceEngine'
import { RealtimeVoiceEngine } from './RealtimeVoiceEngine'
import { RealtimeVoiceSession } from './RealtimeVoiceSession'

export interface IVoiceAnswerOptions {
  /** Instruction for the bot's opening line when the call connects. */
  greeting?: string
  voice?: string
  /** Tune how long the bot waits for the caller to finish before it replies. */
  turnDetection?: ITurnDetectionConfig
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
      media: call.media,
      engine: this.engine,
      connection: call.connection,
      models,
      instructions,
      tools,
      callFunction: (name, args) => this.mindset.callFunction(name, args),
      // Explicit option wins; otherwise use the voice the channel/intent set on
      // the call (`@twilioVoice({ voice })` or an outbound `initiate({ voice })`).
      voice: options.voice ?? call.voice,
      greeting: options.greeting ?? call.greeting,
      turnDetection: options.turnDetection,
    })
  }
}
