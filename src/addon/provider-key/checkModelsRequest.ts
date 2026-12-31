import { keyProblem, ProviderKeyRejectedError } from '@/feature/provider-key'

const TIMEOUT_MS = 10_000

/** List the models of a provider: it proves the key and generates nothing. */
export async function checkModelsRequest(
  url: string,
  headers: Record<string, string>,
): Promise<void> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
  const body: any = await response.json().catch(() => undefined)
  if (response.ok) return
  const { code, type } = body?.error ?? {}
  const problem = keyProblem({ status: response.status, code, type })
  if (problem) throw new ProviderKeyRejectedError(problem)
  throw new Error(`it answered ${response.status}`)
}
