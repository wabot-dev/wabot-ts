import { Logger } from '@/core/logger'
import { container } from '@/core/injection'
import { ICallVoiceRef, IRealtimeModelRef } from '@/feature/mindset'
import { IToolSchema } from '@/feature/tool'
import { audioMs, CallerVoice, PAUSE_MS } from './CallerVoice'
import { CallVoices } from './CallVoices'
import {
  afterLastWords,
  END_CALL_TOOL,
  END_CALL_TOOL_NAME,
  ENDING,
  lastWords,
  WAIT_TOOL,
  WAIT_TOOL_NAME,
} from './EndCall'
import {
  IRealtimeFunctionCall,
  IRealtimeVoiceEngine,
  IRealtimeVoiceEngineSession,
  IRealtimeVoiceSessionConfig,
  ITurnDetectionConfig,
} from './IRealtimeVoiceEngine'
import { IVoiceCallConnection } from './IVoiceCallConnection'
import { IVoiceMediaStream } from './IVoiceMediaStream'
import { askIfThere, Silence, SILENCE_SECONDS } from './Silence'
import { SpokenVoiceEngineSession } from './SpokenVoiceEngineSession'

export interface IRealtimeVoiceSessionOptions {
  media: IVoiceMediaStream
  engine: IRealtimeVoiceEngine
  /** Who prepares the voices of other providers. By default, those registered in the app. */
  voices?: Pick<CallVoices, 'open'>
  connection: IVoiceCallConnection
  /** System instructions (typically the Mindset system prompt). */
  instructions: string
  tools?: IToolSchema[]
  /** Runs a tool the model invoked; returns the result string for the model. */
  callFunction?: (name: string, args: string) => Promise<string>
  /** The models that may answer, best first: the next one is tried if one does not open. */
  models: IRealtimeModelRef[]
  /** Instead of the voice of the model: another one of whoever says it. */
  voice?: string
  /** For the models that do not say one. */
  defaultVoice?: string
  /** If set, the bot speaks first with this instruction when the call connects. */
  greeting?: string
  /** Tune how long the bot waits for the caller to finish before it replies. */
  turnDetection?: ITurnDetectionConfig
  /**
   * After so many seconds in which nobody speaks, the bot asks if they are still
   * there. If they do not answer, it says goodbye and hangs up. Default 10 (none
   * without `endCall`); with `false`, only the limit of the call ends it.
   */
  silenceSeconds?: number | false
  /** Expose a built-in `end_call` tool so the bot can hang up (default true). */
  endCall?: boolean
}

/** Safety cap so a greeting that never reports `response.done` can't hold the
 * caller's mic hostage — after this the session resumes full duplex. */
const GREETING_GUARD_TIMEOUT_MS = 15000

/** Safety cap on waiting for the response that called a tool to end, so a missing
 * `response.done` can't leave the bot silent. */
const RESPONSE_DONE_TIMEOUT_MS = 5000

/** An answer takes a second or two to be heard. After this it is not coming, and
 * the caller would be left in silence. */
const ANSWER_TIMEOUT_MS = 20_000

/** How much voice stops the bot when the app does not say. A noise lasts less. */
const INTERRUPT_AFTER_MS = 250
/** Up to here there was no voice, only a click: nobody says anything so short. */
const CLICK_MS = 80
const WATCH_EVERY_MS = 500
/** What stops the last words of the bot: a "bye, thanks" over them does not. */
const INTERRUPT_GOODBYE_AFTER_MS = 1000
/** In a noisy line, where the caller seems to speak all the time, the bot can still hang up. */
const MAX_GOODBYES = 3
/** After its last words, in case they say something. */
const AFTER_GOODBYE_MS = 1000
/** They said something, and it is not known if they finished. */
const AFTER_GOODBYE_HEARING_MS = 5000

/**
 * Bridges a telephony media stream to a realtime speech engine: pumps audio
 * both ways, drives barge-in (caller speech flushes queued bot audio), and
 * routes the model's tool calls to `callFunction`. Provider-agnostic — the
 * transport and engine are injected.
 */
export class RealtimeVoiceSession {
  private logger = new Logger('wabot:realtime-voice-session')
  private closed = false
  /** While true, the bot is delivering its opening greeting: the caller's audio
   * is held back and barge-in is suppressed so line echo/noise can't clip it. */
  private greetingActive = false
  private greetingTimer?: ReturnType<typeof setTimeout>
  /** One-shot callbacks released on the next `response.done`. */
  private responseDoneWaiters: (() => void)[] = []
  /** Tools running, or done and waiting for the response that called them to end. */
  private callsInProgress = 0
  /** The call ends once the bot says its last words: why. */
  private leaving?: 'bot-ended' | 'silence'
  /** If the bot ends the call now, it has nothing else to say. */
  private saidGoodbye = false
  private goodbyes = 0
  private hangingUp = false
  /** Since when nobody has the turn. */
  private idleSince = 0
  private silence: Silence
  private watch?: ReturnType<typeof setInterval>
  /** When the audio given to the caller will have sounded. */
  private soundsUntil = 0
  /** An answer was asked for, and nothing of it has been heard. */
  private awaitingAnswer = false
  private awaitingSince = 0
  private voice: CallerVoice
  /** The engine hears something, and has not said that it ended. */
  private hearing = false
  /** The bot speaks low: it is not known if what is heard is the caller. */
  private ducked = false
  /** The caller has the turn: they are answered when they finish. */
  private callerSpeaking = false
  /** What is heard cut the bot short: it goes on when it ends, whatever it was. */
  private cutTheBot = false

  private constructor(
    private media: IVoiceMediaStream,
    private engineSession: IRealtimeVoiceEngineSession,
    private options: IRealtimeVoiceSessionOptions,
  ) {
    this.voice = new CallerVoice(media.format)
    // An engine that does not say when they finish does not say that they speak either.
    const canTell = options.endCall !== false && engineSession.onSpeechStopped !== undefined
    const { silenceSeconds = canTell && SILENCE_SECONDS } = options
    this.silence = new Silence(silenceSeconds === false ? Infinity : silenceSeconds * 1000)
  }

  static async start(options: IRealtimeVoiceSessionOptions): Promise<RealtimeVoiceSession> {
    const { silenceSeconds } = options
    if (silenceSeconds !== undefined && silenceSeconds !== false && !(silenceSeconds > 0)) {
      throw new Error(`silenceSeconds must be more than 0, or false (got ${silenceSeconds})`)
    }
    const engineSession = await openFirst(options)

    const session = new RealtimeVoiceSession(options.media, engineSession, options)
    // Open the greeting window before wiring so any caller audio already
    // buffered at connect is held back rather than flushed into the model.
    if (options.greeting) session.beginGreeting()
    session.wire()
    if (session.closed) return session // they hung up while the engine connected

    if (options.greeting) {
      session.answer(options.greeting)
    }

    session.logger.info('voice session started', {
      callId: options.connection.callId,
      direction: options.connection.direction,
    })
    return session
  }

  private wire() {
    const engine = this.engineSession
    this.watch = setInterval(() => this.watchSilence(), WATCH_EVERY_MS)
    this.watch.unref?.()

    this.media.onAudio((audio) => {
      this.voice.heard(audio)
      // Hold the caller's mic while the greeting plays — feeding it in would let
      // line echo/noise trip server VAD and clip the greeting.
      if (this.greetingActive) return
      engine.appendAudio(audio)
      if (this.hearing) this.listen()
    })
    this.media.onDtmf((digit) => {
      this.logger.debug('caller dtmf', { digit })
      this.callerSpoke()
      // Surface keypad input to the model so it can react (IVR-style flows).
      this.tell(`The caller pressed the keypad digit "${digit}".`)
    })
    this.media.onClose(() => this.close('caller-hangup'))

    engine.onAudio((audio) => {
      this.awaitingAnswer = false
      this.soundsUntil = Math.max(this.soundsUntil, Date.now()) + audioMs(audio, this.media.format)
      this.media.play(audio)
    })
    // Barge-in: something was heard. Suppressed during the greeting so it can't
    // be interrupted by echo/noise. While the bot speaks it lowers its voice at
    // once, and stops when what is heard proves to be the caller.
    engine.onSpeechStarted(() => {
      if (this.greetingActive) return
      if (!engine.onSpeechStopped) return this.interrupt()
      this.hearing = true
      this.voice.begin()
      if (this.botIsHeard && this.interruptAfterMs > 0) this.listen()
      else this.interrupt()
    })
    engine.onSpeechStopped?.(() => {
      const { callId } = this.options.connection
      const { turnMs: voiceMs } = this.voice
      const wasOnlyAClick = this.hearing && voiceMs <= CLICK_MS && !this.cutTheBot
      // It was noise, or an "aha": the bot goes on.
      const wasNotForTheBot = !this.callerSpeaking && this.botHasTheTurn && !this.leaving
      this.hearing = this.callerSpeaking = this.cutTheBot = false
      this.duck(false)
      const isAnswered = !wasOnlyAClick && !wasNotForTheBot
      this.logger.debug('the caller finished', { callId, voiceMs, isAnswered })
      if (!isAnswered) return
      // After a silence they came back: a "hello?" is not a goodbye.
      const wasOver = this.leaving === 'bot-ended'
      this.callerSpoke()
      this.answer(wasOver ? afterLastWords(this.options.instructions) : undefined)
    })
    // The greeting turn is over once its response finishes generating AND has
    // finished playing to the caller — resuming before playback drains would let
    // echo of the tail trip barge-in and clip it. Fall back to the guard timeout.
    engine.onResponseDone?.(() => {
      this.awaitingAnswer = false
      // Release anyone waiting for the model to finish generating.
      const waiters = this.responseDoneWaiters
      this.responseDoneWaiters = []
      for (const waiter of waiters) waiter()

      if (!this.greetingActive) return
      void Promise.resolve(this.media.waitForDrain?.(GREETING_GUARD_TIMEOUT_MS)).then(() =>
        this.endGreeting(),
      )
    })
    engine.onFunctionCall((call) => void this.handleFunctionCall(call))
    engine.onError((error) => {
      // A cancel that races a response finishing (barge-in fired just as the
      // response completed) is benign — the response is already gone. Log it at
      // debug so it doesn't read as a real failure.
      if (isBenignCancelRace(error)) {
        this.logger.debug('realtime cancel raced response completion')
        return
      }
      this.awaitingAnswer = false
      this.logger.error(
        'realtime engine error',
        error instanceof Error ? { message: error.message } : { error },
      )
    })
    engine.onClose(() => this.close('engine-closed'))
  }

  private get interruptAfterMs(): number {
    const ms = this.options.turnDetection?.interruptAfterMs ?? INTERRUPT_AFTER_MS
    if (!this.leaving) return ms
    return this.goodbyes > MAX_GOODBYES ? Infinity : Math.max(ms, INTERRUPT_GOODBYE_AFTER_MS)
  }

  /** It speaks, or is about to: a sound now may not be for it. */
  private get botHasTheTurn(): boolean {
    return this.awaitingAnswer || this.callsInProgress > 0 || this.soundsUntil > Date.now()
  }

  /** A short sound does not take the turn from it. */
  private get botIsHeard(): boolean {
    return this.botHasTheTurn || this.leaving !== undefined
  }

  private awaitAnswer() {
    this.awaitingAnswer = true
    this.awaitingSince = Date.now()
  }

  private answer(instructions?: string) {
    this.awaitAnswer()
    this.engineSession.createResponse(instructions)
  }

  /** They said something, that nobody has answered yet. */
  private callerSpoke() {
    // To its goodbye: a "bye" too, or one more thing. The model knows which.
    this.saidGoodbye = this.leaving !== undefined
    this.leaving = undefined
    this.silence.callerSpoke()
  }

  private sayGoodbye(reason: 'bot-ended' | 'silence') {
    this.leaving = reason
    this.goodbyes++
    this.awaitAnswer()
    const instructions = lastWords(this.options.instructions, reason !== 'silence')
    this.engineSession.createResponse(instructions, { tools: false })
    // Whatever happens with it, the call ends.
    void this.waitForResponseDone().then(() => (this.awaitingAnswer = false))
  }

  /** Something that happened, for the model to answer. */
  private tell(event: string) {
    this.awaitAnswer()
    this.engineSession.sendUserText(event)
  }

  private watchSilence() {
    if (this.awaitingAnswer && Date.now() - this.awaitingSince >= ANSWER_TIMEOUT_MS) {
      this.logger.error('the model does not answer', { callId: this.options.connection.callId })
      return this.close('engine-closed')
    }
    const callerSpeaks = this.callerSpeaking && this.voice.turnMs > CLICK_MS
    if (this.greetingActive || callerSpeaks || this.botHasTheTurn) {
      this.idleSince = Date.now()
      return this.silence.isBroken()
    }
    if (this.leaving) return this.hangUp(this.leaving)
    const next = this.silence.next()
    if (!next) return
    this.logger.debug('nobody speaks', { callId: this.options.connection.callId, next })
    if (next === 'goodbye') return this.sayGoodbye('silence')
    this.saidGoodbye = true // or it is asked to say so, by not ending the call
    this.tell(askIfThere(this.options.silenceSeconds || SILENCE_SECONDS))
  }

  /** The bot has said its last words: they have a moment to say something. */
  private hangUp(reason: string) {
    const isHeard = this.hearing && this.voice.turnMs > CLICK_MS
    const waitMs = isHeard ? AFTER_GOODBYE_HEARING_MS : AFTER_GOODBYE_MS
    if (this.hangingUp || Date.now() - this.idleSince < waitMs) return
    this.hangingUp = true
    // By now all should have sounded, unless the line is slow.
    void Promise.resolve(this.media.waitForDrain?.()).then(() => {
      this.hangingUp = false
      if (this.leaving) this.close(reason)
    })
  }

  /** Something is heard as the bot speaks: stop when it proves to be the caller. */
  private listen() {
    if (this.callerSpeaking) return
    const { soundMs, quietMs } = this.voice
    // The bot may have finished meanwhile: then the turn is theirs already.
    if (!this.botIsHeard || soundMs >= this.interruptAfterMs) return this.interrupt()
    this.duck(this.botHasTheTurn && quietMs < PAUSE_MS)
  }

  private duck(on: boolean) {
    if (this.ducked === on) return
    this.ducked = on
    this.media.duck?.(on)
  }

  /**
   * The caller has the turn. Drop bot audio still queued on the wire AND cancel
   * the model's in-progress response so it stops generating.
   */
  private interrupt() {
    const engine = this.engineSession
    this.callerSpeaking = engine.onSpeechStopped !== undefined
    this.cutTheBot ||= this.botHasTheTurn
    this.leaving = undefined
    this.saidGoodbye = false
    const unheardMs = Math.round(this.soundsUntil - Date.now())
    this.soundsUntil = 0
    this.awaitingAnswer = false
    this.media.clear()
    this.ducked = false
    engine.cancelResponse()
    if (unheardMs <= 0) return
    engine.truncate?.(unheardMs)
    const { callId } = this.options.connection
    this.logger.debug('the caller interrupted the bot', { callId, unheardMs })
  }

  /** Start the opening-greeting window (mic held, barge-in suppressed). */
  private beginGreeting() {
    this.greetingActive = true
    this.greetingTimer = setTimeout(() => this.endGreeting(), GREETING_GUARD_TIMEOUT_MS)
    // Don't let the safety timer keep the process alive on its own.
    this.greetingTimer.unref?.()
  }

  /** End the greeting window and resume full-duplex audio + barge-in. */
  private endGreeting() {
    if (!this.greetingActive) return
    this.greetingActive = false
    if (this.greetingTimer) clearTimeout(this.greetingTimer)
    this.greetingTimer = undefined
  }

  /** Resolve once the model reports the current response finished generating,
   * or after a guard timeout so a missing `response.done` can't strand hangup.
   * Resolves immediately when the engine can't report response completion. */
  private waitForResponseDone(): Promise<void> {
    if (!this.engineSession.onResponseDone) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, RESPONSE_DONE_TIMEOUT_MS)
      timer.unref?.()
      this.responseDoneWaiters.push(done)
    })
  }

  private async handleFunctionCall(call: IRealtimeFunctionCall) {
    this.awaitingAnswer = false
    if (call.name === WAIT_TOOL_NAME) {
      // Nothing is asked for after it: the turn is still of the caller.
      this.engineSession.submitToolResult(call.callId, 'Listening.')
      this.silence.botWaits()
      this.logger.debug('the bot waits for the caller to go on')
      return
    }
    // The model may still be generating the response that made this call, and
    // providers reject a new one until it ends: the bot would stay silent.
    const generated = this.waitForResponseDone()
    this.callsInProgress++
    if (call.name === END_CALL_TOOL_NAME) this.endCall(call.callId)
    else this.engineSession.submitToolResult(call.callId, await this.runTool(call))
    await generated
    // Several calls of one response get one answer, with all their results.
    if (--this.callsInProgress > 0 || this.closed) return
    // Not over the caller: they are answered, with this too, when they finish.
    if (this.callerSpeaking) return
    if (!this.leaving) this.answer()
    else if (!this.saidGoodbye) this.sayGoodbye(this.leaving)
  }

  /** The bot wants to end the call: after all that it was doing, and its last words. */
  private endCall(callId: string) {
    this.engineSession.submitToolResult(callId, ENDING)
    const { saidGoodbye } = this
    this.logger.debug('the bot wants to hang up', {
      callId: this.options.connection.callId,
      saidGoodbye,
    })
    // An engine without `tools: false` can use it in the last words.
    if (this.leaving) this.saidGoodbye = true
    else if (!this.callerSpeaking) this.leaving = 'bot-ended'
  }

  private async runTool({ name, arguments: args }: IRealtimeFunctionCall): Promise<string> {
    if (!this.options.callFunction) return 'No tool handler is configured'
    try {
      return await this.options.callFunction(name, args || '{}')
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined
      this.logger.error(`tool '${name}' failed`, message ? { message } : { error })
      return `Error: ${message ?? 'unknown error'}`
    }
  }

  /** Ends the call and tears down both the engine and the media stream. */
  close(reason?: string) {
    if (this.closed) return
    this.closed = true
    clearInterval(this.watch)
    this.hearing = false
    this.endGreeting()
    // Release anyone still awaiting response completion so their wait unwinds
    // instead of dangling until the guard timeout (e.g. caller hangs up first).
    const waiters = this.responseDoneWaiters
    this.responseDoneWaiters = []
    for (const waiter of waiters) waiter()
    this.logger.info('voice session closed', {
      reason,
      callId: this.options.connection.callId,
    })
    try {
      this.engineSession.close()
    } catch (error) {
      this.logger.warn('error closing engine session', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
    try {
      this.media.hangup(reason === 'engine-closed' ? 'failed' : reason)
    } catch (error) {
      this.logger.warn('error hanging up media', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

/**
 * Open the first model that can be. Whatever the reason one cannot, the next is
 * tried: somebody is on the line.
 */
async function openFirst(
  options: IRealtimeVoiceSessionOptions,
): Promise<IRealtimeVoiceEngineSession> {
  let lastError: unknown = new Error('No realtime model was given to answer the call')
  for (const { provider, model, keyId, voice } of options.models) {
    const config: IRealtimeVoiceSessionConfig = {
      provider,
      model,
      keyId,
      instructions: options.instructions,
      tools: withCallTools(options.tools ?? [], options.endCall !== false),
      audioFormat: options.media.format,
      turnDetection: options.turnDetection,
      noiseReduction: options.media.noiseReduction,
    }
    try {
      if (typeof voice !== 'object') {
        return await options.engine.open({
          ...config,
          voice: options.voice ?? voice ?? options.defaultVoice,
        })
      }
      return await openSpoken(options, config, { ...voice, voice: options.voice ?? voice.voice })
    } catch (error) {
      new Logger('wabot:realtime-voice-session').warn(
        `The realtime model '${model}' did not open`,
        error instanceof Error ? { message: error.message } : { error },
      )
      lastError = error
    }
  }
  throw lastError
}

/** The model answers in text, and the voice of another provider says it. */
async function openSpoken(
  { engine, voices = container.resolve(CallVoices) }: IRealtimeVoiceSessionOptions,
  config: IRealtimeVoiceSessionConfig,
  voice: ICallVoiceRef,
): Promise<IRealtimeVoiceEngineSession> {
  const opening = engine.open({ ...config, output: 'text' })
  try {
    // At once: somebody is waiting.
    const [session, callVoice] = await Promise.all([
      opening,
      voices.open(voice, config.audioFormat),
    ])
    return new SpokenVoiceEngineSession(session, callVoice)
  } catch (error) {
    void opening.then(
      (session) => session.close(),
      () => {},
    )
    throw error
  }
}

/** True for the API's "no active response to cancel" error, which barge-in can
 * provoke by racing a response that finished a beat earlier. */
function isBenignCancelRace(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'response_cancel_not_active'
  )
}

/**
 * The tools of the mindset and the ones of any call. A mindset with one of the
 * same name describes it in its own way.
 *
 * @internal
 */
export function withCallTools(tools: IToolSchema[], canEnd: boolean): IToolSchema[] {
  const builtIn = canEnd ? [END_CALL_TOOL, WAIT_TOOL] : [WAIT_TOOL]
  return [...tools, ...builtIn.filter(({ name }) => !tools.some((tool) => tool.name === name))]
}
