/** Kapso answered with an error. */
export class KapsoApiError extends Error {
  constructor(
    what: string,
    readonly status: number,
    body: string,
  ) {
    super(`Kapso ${what} failed: ${status} ${body}`)
    this.name = 'KapsoApiError'
  }
}

export interface IKapsoPhoneNumber {
  /** Meta's phone number id. */
  phone_number_id: string
  name?: string
  display_phone_number?: string
}

export interface IKapsoWebhook {
  url: string
  secret_key: string
  events: string[]
}

/** The part of Kapso's platform API that sets up a number and its webhooks. */
export class KapsoApi {
  constructor(
    private apiKey: string,
    private phoneNumberId: string,
  ) {}

  async getPhoneNumber(): Promise<IKapsoPhoneNumber> {
    const { data } = await this.request('get phone number', 'GET', '')
    return data
  }

  /** Create the webhook, or change the one whose URL contains `mark`. */
  async saveWebhook(mark: string, webhook: IKapsoWebhook): Promise<void> {
    const [id] = await this.findWebhooks(mark)
    const body = {
      whatsapp_webhook: {
        ...webhook,
        active: true,
        buffer_enabled: false,
        payload_version: 'v2',
      },
    }
    if (id) await this.request('update webhook', 'PATCH', `/webhooks/${id}`, body)
    else await this.request('create webhook', 'POST', '/webhooks', body)
  }

  async deleteWebhooks(mark: string): Promise<void> {
    for (const id of await this.findWebhooks(mark)) {
      await this.request('delete webhook', 'DELETE', `/webhooks/${id}`)
    }
  }

  private async findWebhooks(mark: string): Promise<string[]> {
    const query = `/webhooks?url_contains=${encodeURIComponent(mark)}`
    const { data } = await this.request('list webhooks', 'GET', query)
    // Looked at here too: if the filter did not work, the ones of other apps would be changed.
    return (data as { id: string; url: string }[])
      .filter(({ url }) => url.includes(mark))
      .map(({ id }) => id)
  }

  private async request(what: string, method: string, path: string, body?: object): Promise<any> {
    const number = encodeURIComponent(this.phoneNumberId)
    const response = await fetch(
      `https://api.kapso.ai/platform/v1/whatsapp/phone_numbers/${number}${path}`,
      {
        method,
        headers: {
          'X-API-Key': this.apiKey,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      },
    )
    if (!response.ok) throw new KapsoApiError(what, response.status, await response.text())
    return response.status === 204 ? undefined : response.json()
  }
}
