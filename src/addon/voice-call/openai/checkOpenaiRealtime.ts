import { Secret } from '@/core/secrets'
import { keyProblem, ProviderKeyRejectedError } from '@/feature/provider-key'
import { IRealtimeSocket } from './IRealtimeSocket'
import { parseRealtimeEvent, realtimeEventError } from './openaiRealtimeEvents'
import { openaiRealtimeSocket } from './openaiRealtimeWsSocket'

const TIMEOUT_MS = 10_000

/**
 * Open a Realtime session with a key and close it as soon as OpenAI creates it:
 * it proves the key and its access to the model, and generates nothing.
 */
export async function checkOpenaiRealtime(
  key: Secret,
  model: string,
  socket: IRealtimeSocket = openaiRealtimeSocket(model, key.reveal()),
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('it did not answer')), TIMEOUT_MS)
      socket.onMessage((raw) => {
        const event = parseRealtimeEvent(raw)
        if (event.type === 'session.created') resolve()
        if (event.type === 'error')
          reject(realtimeEventError('it refused the session', event.error))
      })
      socket.onError(reject)
      socket.onClose(() => reject(new Error('it closed the session')))
    })
  } catch (error) {
    const problem = keyProblem(error)
    if (problem) throw new ProviderKeyRejectedError(problem, error)
    const { code, status } = error as { code?: unknown; status?: unknown }
    if (code === 'model_not_found' || status === 404) {
      throw new ProviderKeyRejectedError(`The key has no access to the model ${model}`, error)
    }
    throw error
  } finally {
    clearTimeout(timer)
    socket.close()
  }
}
