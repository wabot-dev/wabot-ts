import WebSocket from 'ws'
import { onSocketMessage } from '@/feature/voice-call/onSocketMessage'
import { IRealtimeSocket } from './IRealtimeSocket'

export interface IOpenaiRealtimeWsOptions {
  url: string
  headers: Record<string, string>
}

/** Default {@link IRealtimeSocket} backed by the `ws` client (supports headers). */
export function openaiRealtimeWsSocket(options: IOpenaiRealtimeWsOptions): IRealtimeSocket {
  const ws = new WebSocket(options.url, { headers: options.headers })
  return {
    send: (data) => ws.send(data),
    close: () => ws.close(),
    onOpen: (listener) => ws.on('open', listener),
    onMessage: (listener) => onSocketMessage(ws, (data) => listener(data.toString())),
    onClose: (listener) => ws.on('close', () => listener()),
    onError: (listener) => ws.on('error', (error) => listener(withStatus(error))),
  }
}

/** A connection to a model of the Realtime API of OpenAI. */
export function openaiRealtimeSocket(model: string, apiKey: string): IRealtimeSocket {
  return openaiRealtimeWsSocket({
    url: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`,
    // GA Realtime API: no OpenAI-Beta header (the beta shape is disabled).
    headers: { Authorization: `Bearer ${apiKey}` },
  })
}

/** `ws` says the HTTP status of a refused connection only in the message. */
function withStatus(error: Error): Error {
  const [, status] = /^Unexpected server response: (\d{3})$/.exec(error.message) ?? []
  return status ? Object.assign(error, { status: Number(status) }) : error
}
