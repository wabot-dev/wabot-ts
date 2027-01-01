import { container } from '@/core/injection'
import { Secret } from '@/core/secrets'
import { ProviderKeyKindStore } from '@/feature/provider-key'
import { OpenAI } from 'openai'

/** The client of the app, and one for each key that a user brings. */
export class OpenaiClients {
  /** Without a key of its own, an app can still use the ones of its users. */
  private own =
    process.env.OPENAI_API_KEY || !container.resolve(ProviderKeyKindStore).offers('openai')
      ? new OpenAI()
      : undefined

  get(apiKey?: Secret): OpenAI {
    if (apiKey) {
      return new OpenAI({
        apiKey: apiKey.reveal(),
        defaultHeaders: withoutThoseOfTheApp(`Bearer ${apiKey.reveal()}`),
        // By default they come from the app's environment, and are not of this key.
        organization: null,
        project: null,
        baseURL: 'https://api.openai.com/v1',
      })
    }
    if (!this.own) {
      throw new Error('OPENAI_API_KEY is not set, and the model does not say the keyId of a user')
    }
    return this.own
  }
}

/**
 * The client adds the headers of `OPENAI_CUSTOM_HEADERS` (a line for each one)
 * to whatever it sends: `null` takes one off.
 */
function withoutThoseOfTheApp(authorization: string): Record<string, string | null> {
  const names = (process.env.OPENAI_CUSTOM_HEADERS ?? '')
    .split('\n')
    .filter((line) => line.includes(':'))
    .map((line) => line.slice(0, line.indexOf(':')).trim().toLowerCase())
  return Object.fromEntries(
    names.map((name) => [name, name === 'authorization' ? authorization : null]),
  )
}
