import { IHubSpotConversationMessage } from './IHubSpotWebhookEvent'

/** HubSpot waits 5 s for the answer to a webhook, which waits for this. */
const TIMEOUT_MS = 4000

/** Read a message of a thread. `null` if there is no such message. */
export async function readHubSpotMessage(
  threadId: string,
  messageId: string,
  accessToken: string,
): Promise<IHubSpotConversationMessage | null> {
  const thread = encodeURIComponent(threadId)
  const message = encodeURIComponent(messageId)
  const response = await fetch(
    `https://api.hubapi.com/conversations/v3/conversations/threads/${thread}/messages/${message}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  )
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`${response.status} ${await response.text()}`)
  }
  return (await response.json()) as IHubSpotConversationMessage
}
