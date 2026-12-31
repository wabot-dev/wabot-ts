import { singleton } from '@/core/injection'
import { UnionAudioSpeechSynthesizer } from '@/feature/chat-bot/UnionAudioSpeechSynthesizer'
import { ICallVoiceRef } from '@/feature/mindset'
import { VoiceAudioFormat } from './IVoiceMediaStream'

/** Longest wait for more audio: somebody is on the line, hearing nothing. */
const MAX_SILENCE_MS = 5000
/** The bytes of a sample, and of half a second: the caller interrupts, and little is already on its way. */
const BYTES: Record<VoiceAudioFormat, { sample: number; chunk: number }> = {
  g711_ulaw: { sample: 1, chunk: 4000 },
  pcm16: { sample: 2, chunk: 24_000 },
}

/** A voice of another provider, ready for a call. */
export interface ICallVoice {
  /** Say a sentence. The audio is in the format of the call. */
  say(text: string, options: { previousText?: string; signal: AbortSignal }): AsyncIterable<Buffer>
}

/** Prepares the voice of another provider for each call. */
@singleton()
export class CallVoices {
  constructor(private synthesizer: UnionAudioSpeechSynthesizer) {}

  /**
   * It says a word that nobody hears: that way a voice that does not exist, or a
   * key without credit, is known while another model can still answer the call.
   */
  open(ref: ICallVoiceRef, audioFormat: VoiceAudioFormat): Promise<ICallVoice> {
    return this.synthesizer.use(ref, async (adapter, key) => {
      if (!adapter.stream) {
        throw new Error(
          `${adapter.constructor.name} has no voice for calls: it does not implement stream()`,
        )
      }
      const { model, voice } = ref
      const say: ICallVoice['say'] = (text, { previousText, signal }) =>
        withoutSilences(signal, (signal) =>
          adapter.stream!({
            model,
            voice,
            text,
            previousText,
            audioFormat,
            apiKey: key?.apiKey,
            signal,
          }),
        )
      await hearOneWord(say)
      return {
        async *say(text, options) {
          try {
            yield* inChunks(say(text, options), audioFormat)
          } catch (error) {
            if (!options.signal.aborted) await key?.report(error)
            throw error
          }
        },
      }
    })
  }
}

async function hearOneWord(say: ICallVoice['say']): Promise<void> {
  const stop = new AbortController()
  try {
    for await (const audio of say('Ok.', { signal: stop.signal })) {
      if (audio.length > 0) return
    }
  } finally {
    stop.abort()
  }
  throw new Error('The voice gave no audio')
}

/** A stream that stops giving audio fails, instead of leaving them waiting. */
async function* withoutSilences(
  signal: AbortSignal,
  stream: (signal: AbortSignal) => AsyncIterable<Buffer>,
): AsyncGenerator<Buffer> {
  const late = new AbortController()
  const wait = () =>
    setTimeout(
      () => late.abort(new Error(`The voice gave no audio for ${MAX_SILENCE_MS / 1000} seconds`)),
      MAX_SILENCE_MS,
    )
  let timer = wait()
  try {
    for await (const audio of stream(AbortSignal.any([signal, late.signal]))) {
      clearTimeout(timer)
      yield audio
      timer = wait()
    }
  } catch (error) {
    throw late.signal.aborted ? late.signal.reason : error
  } finally {
    clearTimeout(timer)
  }
}

/** Short chunks that never cut a sample in two, as the network may do. */
async function* inChunks(
  audio: AsyncIterable<Buffer>,
  format: VoiceAudioFormat,
): AsyncGenerator<Buffer> {
  const { sample, chunk } = BYTES[format]
  let pending: Buffer = Buffer.alloc(0)
  for await (const piece of audio) {
    pending = pending.length > 0 ? Buffer.concat([pending, piece]) : piece
    // The rest of a sample waits for the next piece.
    const whole = pending.length - (pending.length % sample)
    for (let at = 0; at < whole; at += chunk) {
      yield pending.subarray(at, Math.min(at + chunk, whole))
    }
    pending = pending.subarray(whole)
  }
}
