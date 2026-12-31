import { Secret } from '@/core/secrets'

/** Twilio answered with an error. @internal */
export class TwilioApiError extends Error {
  constructor(
    what: string,
    readonly status: number,
    body: string,
  ) {
    super(`Twilio ${what} failed: ${status} ${body.slice(0, 300)}`)
    this.name = 'TwilioApiError'
  }
}

/** A number of an account (`IncomingPhoneNumber`), and what answers its calls. */
export interface ITwilioNumber {
  sid: string
  /** E.164. */
  phone_number: string
  friendly_name?: string | null
  capabilities?: { voice?: boolean } | null
  voice_url?: string | null
  voice_method?: string | null
  /** With an application or a trunk, Twilio ignores `voice_url`. */
  voice_application_sid?: string | null
  trunk_sid?: string | null
}

const API = 'https://api.twilio.com'
const TRUNKING_API = 'https://trunking.twilio.com'

/** The part of Twilio's API that sets up a number and changes a call in progress. @internal */
export class TwilioApi {
  constructor(
    private accountSid: string,
    private authToken: Secret,
  ) {}

  /** The numbers of the account, or only the one given. */
  async listNumbers(phoneNumber?: string): Promise<ITwilioNumber[]> {
    const query = new URLSearchParams({ PageSize: '1000' })
    if (phoneNumber) query.set('PhoneNumber', phoneNumber)
    const numbers: ITwilioNumber[] = []
    let next: string | null | undefined = `${this.path('IncomingPhoneNumbers')}?${query}`
    while (next) {
      const page: { incoming_phone_numbers: ITwilioNumber[]; next_page_uri?: string | null } =
        await this.request('list numbers', 'GET', `${API}${next}`)
      numbers.push(...page.incoming_phone_numbers)
      next = page.next_page_uri
    }
    // Twilio also gives those that contain what is asked.
    return phoneNumber ? numbers.filter((number) => number.phone_number === phoneNumber) : numbers
  }

  getNumber(sid: string): Promise<ITwilioNumber> {
    return this.request('get number', 'GET', this.url(`IncomingPhoneNumbers/${sid}`))
  }

  updateNumber(sid: string, changes: Record<string, string>): Promise<ITwilioNumber> {
    const url = this.url(`IncomingPhoneNumbers/${sid}`)
    return this.request('update number', 'POST', url, changes)
  }

  async removeFromTrunk(trunkSid: string, numberSid: string): Promise<void> {
    const url = `${TRUNKING_API}/v1/Trunks/${trunkSid}/PhoneNumbers/${numberSid}`
    await this.request('remove number from trunk', 'DELETE', url)
  }

  /** Change what a call in progress does. */
  async updateCall(callSid: string, twiml: string): Promise<void> {
    const url = this.url(`Calls/${encodeURIComponent(callSid)}`)
    await this.request('update call', 'POST', url, { Twiml: twiml })
  }

  private path(resource: string): string {
    return `/2010-04-01/Accounts/${this.accountSid}/${resource}.json`
  }

  private url(resource: string): string {
    return `${API}${this.path(resource)}`
  }

  private async request(
    what: string,
    method: string,
    url: string,
    fields?: Record<string, string>,
  ): Promise<any> {
    const credentials = `${this.accountSid}:${this.authToken.reveal()}`
    const response = await fetch(url, {
      method,
      headers: { Authorization: `Basic ${Buffer.from(credentials).toString('base64')}` },
      body: fields && new URLSearchParams(fields),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new TwilioApiError(what, response.status, await response.text())
    return response.status === 204 ? undefined : response.json()
  }
}
