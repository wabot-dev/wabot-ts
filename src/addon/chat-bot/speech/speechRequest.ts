/** A request to a speech provider. Throws what it answers if it refuses it. */
export async function speechRequest(
  provider: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const response = await fetch(url, init)
  if (response.ok) return response
  const body: any = await response.json().catch(() => undefined)
  // ElevenLabs says `detail`; the servers with the API of OpenAI, `error` or `detail`.
  const problem = body?.detail ?? body?.error ?? {}
  const message = typeof problem === 'string' ? problem : problem.message
  throw Object.assign(new Error(`${provider}: ${message ?? `it answered ${response.status}`}`), {
    status: response.status,
    // In older answers of ElevenLabs the code comes in `status`.
    code: problem.code ?? problem.status,
    type: problem.type,
  })
}

/** The audio of an answer, as it arrives. */
export async function* audioOf(response: Response): AsyncGenerator<Buffer> {
  if (!response.body) return
  const reader = response.body.getReader()
  try {
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      yield Buffer.from(read.value.buffer, read.value.byteOffset, read.value.byteLength)
    }
  } finally {
    // Whoever listens may leave before the end.
    await reader.cancel().catch(() => {})
  }
}
