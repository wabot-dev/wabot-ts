import type { IRealtimeFunctionCall, IRealtimeVoiceEngineSession } from '@/feature/voice-call'
import { END_CALL_TOOL_NAME, ENDING, lastWords, WAIT_TOOL_NAME } from '@/feature/voice-call/EndCall'
import { withoutTokens } from '@/feature/voice-call/SpeechText'
import type { IBehaviorTestLine } from './BehaviorTest'

const ANSWER_TIMEOUT_MS = 45_000
/** Tools one after the other without a word: nobody waits so long on the phone. */
const MAX_TOOL_ROUNDS = 10

/** A call with the model that answers the real ones, by text. */
export class TextCall {
  /** The bot said goodbye and hung up. */
  ended = false
  private said = ''
  /** The bot said something, or hung up, since the person spoke. */
  private answered = false
  private running: Promise<void>[] = []
  private rounds = 0
  /** It wants to hang up, and then it is asked for its last words. */
  private goodbye?: 'wanted' | 'asked'
  private waiting?: { resolve: () => void; reject: (error: Error) => void }
  private broken?: Error

  constructor(
    private session: IRealtimeVoiceEngineSession,
    private instructions: string,
    private lines: IBehaviorTestLine[],
    private callTool: (name: string, args: string) => Promise<string>,
  ) {
    if (!session.onText || !session.onResponseDone) {
      throw new Error(`${session.constructor.name} cannot answer in text, so it cannot be tested`)
    }
    session.onText((delta) => (this.said += delta))
    session.onFunctionCall((call) => {
      this.note() // what it said before using the tool
      if (call.name === WAIT_TOOL_NAME) {
        // To be silent is not an answer to somebody who said all they had to.
        this.session.submitToolResult(call.callId, 'Listening.')
        return
      }
      this.running.push(this.run(call))
    })
    session.onResponseDone(() => {
      this.responseDone().catch((error) => this.fail(error))
    })
    session.onError((error) => this.fail(error))
    session.onClose(() => this.fail(new Error('The model closed the session')))
  }

  /** Say something to the bot, and wait for all that it answers and does. */
  async say(text: string): Promise<void> {
    this.lines.push({ who: 'caller', text })
    this.answered = false
    await this.wait(() => this.session.sendUserText(text))
    // Some models give an empty answer now and then. On the phone they ask again.
    if (!this.answered) await this.wait(() => this.session.createResponse())
    if (!this.answered) throw new Error('The model answered nothing')
  }

  fail(error: unknown): void {
    this.broken ??= toError(error)
    this.waiting?.reject(this.broken)
    this.waiting = undefined
  }

  private async wait(ask: () => void): Promise<void> {
    if (this.broken) throw this.broken
    this.rounds = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        this.waiting = { resolve, reject }
        const seconds = ANSWER_TIMEOUT_MS / 1000
        const late = () => this.fail(new Error(`The model did not answer in ${seconds} seconds`))
        timer = setTimeout(late, ANSWER_TIMEOUT_MS)
        ask()
      })
    } finally {
      clearTimeout(timer)
    }
  }

  private async responseDone(): Promise<void> {
    this.note()
    const running = this.running.splice(0)
    await Promise.all(running)
    if (this.goodbye === 'asked') this.ended = this.answered = true
    if (running.length === 0 || this.ended) {
      this.waiting?.resolve()
      this.waiting = undefined
      return
    }
    if (++this.rounds > MAX_TOOL_ROUNDS) {
      throw new Error(`The model used tools ${MAX_TOOL_ROUNDS} times in a row without answering`)
    }
    if (this.broken) return
    // Several calls of one response get one answer, with all their results.
    if (!this.goodbye) return this.session.createResponse()
    this.goodbye = 'asked'
    this.session.createResponse(lastWords(this.instructions), { tools: false })
  }

  private async run({ callId, name, arguments: args }: IRealtimeFunctionCall): Promise<void> {
    if (name === END_CALL_TOOL_NAME) {
      this.goodbye ??= 'wanted'
      this.session.submitToolResult(callId, ENDING)
      return
    }
    const line = { who: 'tool' as const, tool: name, args: args || '{}', result: '' }
    this.lines.push(line)
    try {
      line.result = await this.callTool(name, line.args)
    } catch (error) {
      line.result = `Error: ${toError(error).message}`
    }
    this.session.submitToolResult(callId, line.result)
  }

  private note(): void {
    const text = withoutTokens(this.said).trim()
    this.said = ''
    if (!text) return
    this.answered = true
    this.lines.push({ who: 'bot', text })
  }
}

/** Providers also give plain objects as errors. */
export function toError(error: unknown): Error {
  if (error instanceof Error) return error
  const message = (error as { message?: unknown } | undefined)?.message
  return new Error(typeof message === 'string' ? message : JSON.stringify(error))
}
