import { keyProblem } from '@/feature/provider-key/keyProblem'
import { ICallVoice } from './CallVoices'
import { IRealtimeFunctionCall, IRealtimeVoiceEngineSession } from './IRealtimeVoiceEngine'
import { SpeechText } from './SpeechText'

/**
 * A realtime model that answers in text, said by the voice of another provider.
 * For who bridges the call it is one more session that gives audio: an answer is
 * done when all of it has been said.
 */
export class SpokenVoiceEngineSession implements IRealtimeVoiceEngineSession {
  readonly onSpeechStopped?: IRealtimeVoiceEngineSession['onSpeechStopped']
  private text = new SpeechText()
  /** Aborted when the caller interrupts: the rest of the answer is not said. */
  private answer = new AbortController()
  /** The sentences, one after the other. */
  private saying: Promise<void> = Promise.resolve()
  private previousText?: string
  private audioListener?: (audioBase64: string) => void
  private responseDoneListener?: () => void
  private closeListener?: () => void
  private errorListener?: (error: unknown) => void

  constructor(
    private session: IRealtimeVoiceEngineSession,
    private voice: ICallVoice,
  ) {
    if (!session.onText || !session.onResponseDone) {
      throw new Error(
        `${session.constructor.name} cannot answer in text, so only its own voices can be used`,
      )
    }
    this.onSpeechStopped = session.onSpeechStopped?.bind(session)
    session.onText((delta) => this.enqueue(this.text.push(delta)))
    session.onResponseDone(() => {
      this.enqueue(this.text.flush())
      this.saying = this.saying.then(() => this.responseDoneListener?.())
    })
  }

  cancelResponse() {
    this.shutUp()
    this.session.cancelResponse()
  }

  close() {
    this.shutUp()
    this.session.close()
  }

  appendAudio(audioBase64: string) {
    this.session.appendAudio(audioBase64)
  }
  submitToolResult(callId: string, output: string) {
    this.session.submitToolResult(callId, output)
  }
  createResponse(instructions?: string, options?: { tools?: false }) {
    this.session.createResponse(instructions, options)
  }
  sendUserText(text: string) {
    this.session.sendUserText(text)
  }

  onAudio(listener: (audioBase64: string) => void) {
    this.audioListener = listener
  }
  onResponseDone(listener: () => void) {
    this.responseDoneListener = listener
  }
  onSpeechStarted(listener: () => void) {
    this.session.onSpeechStarted(listener)
  }
  onFunctionCall(listener: (call: IRealtimeFunctionCall) => void) {
    this.session.onFunctionCall(listener)
  }
  onClose(listener: () => void) {
    this.closeListener = listener
    this.session.onClose(listener)
  }
  onError(listener: (error: unknown) => void) {
    this.errorListener = listener
    this.session.onError(listener)
  }

  private shutUp() {
    this.answer.abort()
    this.answer = new AbortController()
    this.text.reset()
    this.previousText = undefined
  }

  private enqueue(sentences: string[]) {
    const { signal } = this.answer
    for (const sentence of sentences) {
      this.saying = this.saying.then(() => this.say(sentence, signal))
    }
  }

  private async say(sentence: string, signal: AbortSignal, isRetry = false): Promise<void> {
    if (signal.aborted) return
    let heard = false
    try {
      const { previousText } = this
      for await (const audio of this.voice.say(sentence, { previousText, signal })) {
        if (signal.aborted) return
        heard = true
        this.audioListener?.(audio.toString('base64'))
      }
      this.previousText = sentence
    } catch (error) {
      if (signal.aborted) return
      if (!heard && !isRetry && !keyProblem(error)) return this.say(sentence, signal, true)
      this.errorListener?.(error)
      // Better to hang up than to leave them talking to a bot that cannot be heard.
      if (!heard) {
        this.close()
        this.closeListener?.()
      }
    }
  }
}
