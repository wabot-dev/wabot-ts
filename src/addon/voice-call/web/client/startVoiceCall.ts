import {
  IWebVoiceClientMessage,
  IWebVoiceServerMessage,
  WEB_VOICE_PROCESSOR,
  WEB_VOICE_REFUSED,
  WEB_VOICE_WORKLET,
  WebVoiceRefusal,
} from '../webVoiceProtocol'

// Runs in the browser. Nothing here may touch `window` when it is imported: an
// island's module is loaded in the server too, to render the page.

const SOUND_TIMEOUT_MS = 2000

/** `listening`: it is the person's turn. `speaking`: the bot is heard. */
export type VoiceCallState = 'connecting' | 'listening' | 'speaking' | 'ended'

/**
 * Why a call ended:
 *
 * - `hung-up`: the page did, with `hangUp()` or its `signal`.
 * - `bot-ended`: the bot said goodbye.
 * - `silence`: nobody spoke, and the bot hung up.
 * - `time-limit`: it reached the `maxSeconds` of its link.
 * - `failed`: the app could not go on with it.
 * - `shutdown`: the app is restarting.
 * - `microphone-lost`: it was unplugged, or its permission removed.
 * - `lost`: the connection dropped.
 *
 * Or what the app gave to `RealtimeVoiceSession.close(reason)`.
 */
export type VoiceCallEnd =
  | 'hung-up'
  | 'bot-ended'
  | 'silence'
  | 'time-limit'
  | 'failed'
  | 'shutdown'
  | 'microphone-lost'
  | 'lost'
  | (string & {})

export type VoiceCallErrorCode =
  | WebVoiceRefusal
  /** The person, or the browser's settings, did not allow the microphone. */
  | 'MICROPHONE_DENIED'
  | 'MICROPHONE_NOT_FOUND'
  /** Another program has the microphone, or the device failed. */
  | 'MICROPHONE_FAILED'
  /** The page is not on https (or localhost), or the browser is too old. */
  | 'NOT_SUPPORTED'
  /** The browser plays no sound yet: start the call from a click. */
  | 'NEEDS_CLICK'
  /** The app did not answer, or could not take the call. */
  | 'UNREACHABLE'
  /** `signal` was aborted before the call began. */
  | 'CANCELLED'

/** A call that did not begin: show something by its `code`. */
export class VoiceCallError extends Error {
  constructor(
    readonly code: VoiceCallErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'VoiceCallError'
  }
}

export interface IStartVoiceCallOptions {
  onState?: (state: VoiceCallState) => void
  /** Give up connecting, or hang up: abort it when the component goes away. */
  signal?: AbortSignal
  /** A `deviceId` of `navigator.mediaDevices.enumerateDevices()`. Default: the browser's. */
  microphoneId?: string
}

export interface IOngoingVoiceCall {
  readonly state: VoiceCallState
  /** Settles when the call ends, with the reason. It never rejects. */
  readonly ended: Promise<VoiceCallEnd>
  /** While true the bot hears silence. */
  muted: boolean
  hangUp(): void
}

/**
 * Call the app's voice bot from this page. `link` is the `url` of
 * `WebVoiceCalls.create`, or better a function that asks the app for one: it
 * runs after the person allowed the microphone, so the link does not expire
 * while they decide.
 *
 * Call it from a click: browsers play sound only after one.
 *
 * ```ts
 * const call = await startVoiceCall(
 *   async () => (await (await fetch('/api/voice-calls', { method: 'POST' })).json()).url,
 *   { onState: setState },
 * )
 * button.onclick = () => call.hangUp()
 * const reason = await call.ended
 * ```
 *
 * Throws a {@link VoiceCallError} if the call does not begin, or what `link` throws.
 */
export async function startVoiceCall(
  link: string | (() => string | Promise<string>),
  options: IStartVoiceCallOptions = {},
): Promise<IOngoingVoiceCall> {
  if (
    typeof AudioWorkletNode === 'undefined' ||
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    throw new VoiceCallError(
      'NOT_SUPPORTED',
      'Voice calls need a page on https (or localhost) and a current browser',
    )
  }
  const call = new BrowserVoiceCall(options)
  await call.start(link)
  return call
}

class BrowserVoiceCall implements IOngoingVoiceCall {
  readonly ended: Promise<VoiceCallEnd>
  private current: VoiceCallState = 'connecting'
  private settleEnded!: (reason: VoiceCallEnd) => void
  private context?: AudioContext
  private node?: AudioWorkletNode
  private microphone?: MediaStream
  private source?: MediaStreamAudioSourceNode
  private socket?: WebSocket
  private isMuted = false
  /** Rejects what is being awaited while connecting. */
  private abandon!: (error: VoiceCallError) => void
  private readonly abandoned: Promise<never>
  private readonly onAbort = () => {
    this.abandon(new VoiceCallError('CANCELLED', 'The call was cancelled'))
    this.end('hung-up')
  }

  constructor(private options: IStartVoiceCallOptions) {
    this.ended = new Promise((resolve) => (this.settleEnded = resolve))
    this.abandoned = new Promise((_, reject) => (this.abandon = reject))
    this.abandoned.catch(() => {})
  }

  get state(): VoiceCallState {
    return this.current
  }

  get muted(): boolean {
    return this.isMuted
  }
  set muted(muted: boolean) {
    this.isMuted = muted
    // The track goes on with silence, which is how the bot knows the turn ended.
    for (const track of this.microphone?.getAudioTracks() ?? []) track.enabled = !muted
  }

  hangUp(): void {
    this.end('hung-up')
  }

  async start(link: string | (() => string | Promise<string>)): Promise<void> {
    const { signal } = this.options
    try {
      this.options.onState?.('connecting')
      if (signal?.aborted) this.onAbort()
      else signal?.addEventListener('abort', this.onAbort, { once: true })
      await Promise.race([this.connect(link), this.abandoned])
    } catch (error) {
      this.end('failed')
      throw error
    }
  }

  private async connect(link: string | (() => string | Promise<string>)): Promise<void> {
    this.stopIfEnded()
    // Before waiting for anything: Safari allows sound only within the click.
    const context = new AudioContext({ latencyHint: 'interactive' })
    this.context = context
    context.resume().catch(() => {})

    const microphone = await openMicrophone(this.options.microphoneId)
    this.microphone = microphone
    if (this.current === 'ended') stopTracks(microphone)
    this.stopIfEnded()
    for (const track of microphone.getAudioTracks()) {
      track.addEventListener('ended', () => this.end('microphone-lost'))
    }

    const url = typeof link === 'function' ? await link() : link
    this.stopIfEnded()
    const worklet = workletUrl(url)
    try {
      await context.audioWorklet.addModule(worklet)
    } catch (cause) {
      throw new VoiceCallError('UNREACHABLE', 'The app did not answer', { cause })
    }
    await requireSound(context)
    this.stopIfEnded()

    const node = new AudioWorkletNode(context, WEB_VOICE_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 1,
      channelCountMode: 'explicit',
    })
    this.node = node
    await this.open(url, node)
    this.source = context.createMediaStreamSource(microphone)
    this.source.connect(node)
    node.connect(context.destination)
    this.setState('listening')
  }

  private open(url: string, node: AudioWorkletNode): Promise<void> {
    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    node.port.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer) {
        if (socket.readyState === WebSocket.OPEN) socket.send(data)
      } else if (data.playing !== undefined) {
        this.setState(data.playing ? 'speaking' : 'listening')
      } else if (data.drained !== undefined) {
        const message: IWebVoiceClientMessage = { type: 'drained', id: data.drained }
        // It left the processor, but it is heard after the delay of the device.
        setTimeout(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
        }, this.outputDelayMs())
      }
    }
    return new Promise((resolve, reject) => {
      socket.onmessage = ({ data }) => {
        if (data instanceof ArrayBuffer) {
          node.port.postMessage(data, [data])
          return
        }
        const message = JSON.parse(data) as IWebVoiceServerMessage
        if (message.type === 'ready') resolve()
        else if (message.type === 'clear') node.port.postMessage({ clear: true })
        else if (message.type === 'duck') node.port.postMessage({ duck: message.on })
        else if (message.type === 'drain') node.port.postMessage({ drain: message.id })
      }
      socket.onclose = ({ code, reason }) => {
        // Only the first one counts: once the call began, this rejects nothing.
        reject(
          code === WEB_VOICE_REFUSED
            ? new VoiceCallError(reason as WebVoiceRefusal, 'The link of this call does not work')
            : new VoiceCallError('UNREACHABLE', 'The app did not take the call'),
        )
        this.end(reason || 'lost')
      }
    })
  }

  private outputDelayMs(): number {
    const { baseLatency = 0, outputLatency = 0 } = this.context ?? {}
    return (baseLatency + outputLatency) * 1000
  }

  private stopIfEnded(): void {
    if (this.current === 'ended') throw new VoiceCallError('CANCELLED', 'The call was cancelled')
  }

  private setState(state: VoiceCallState): void {
    if (this.current === 'ended' || this.current === state) return
    this.current = state
    this.options.onState?.(state)
  }

  private end(reason: VoiceCallEnd): void {
    if (this.current === 'ended') return
    this.setState('ended')
    this.options.signal?.removeEventListener('abort', this.onAbort)
    if (this.node) {
      this.node.port.onmessage = null
      this.node.disconnect()
    }
    this.source?.disconnect()
    // Also turns off the browser's sign that the page is listening.
    if (this.microphone) stopTracks(this.microphone)
    void this.context?.close().catch(() => {})
    this.socket?.close(1000)
    this.settleEnded(reason)
  }
}

async function openMicrophone(deviceId?: string): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        // Without it the bot hears itself in the speakers, and stops to listen.
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    })
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : ''
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new VoiceCallError('MICROPHONE_DENIED', 'The microphone is not allowed', { cause })
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      throw new VoiceCallError('MICROPHONE_NOT_FOUND', 'There is no microphone', { cause })
    }
    throw new VoiceCallError('MICROPHONE_FAILED', 'The microphone does not work', { cause })
  }
}

/** A context that may not play stays suspended, and its `resume()` never settles. */
async function requireSound(context: AudioContext): Promise<void> {
  if (context.state === 'running') return
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<void>((resolve) => (timer = setTimeout(resolve, SOUND_TIMEOUT_MS)))
  await Promise.race([context.resume().catch(() => {}), waited])
  clearTimeout(timer)
  if ((context.state as AudioContextState) !== 'running') {
    throw new VoiceCallError('NEEDS_CLICK', 'The browser plays no sound: call from a click')
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop()
}

/** `wss://app/voice/web?call=…` → `https://app/voice/web/worklet.js` */
function workletUrl(link: string): string {
  const url = new URL(link)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname += `/${WEB_VOICE_WORKLET}`
  url.search = ''
  return url.href
}
