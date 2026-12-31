export type IHubSpotWebhookEvent = IHubSpotConversationNewMessageEvent | IHubSpotUnknownEvent

export type IHubSpotWebhookEventBatch = IHubSpotWebhookEvent[]

/** Says that there is a message, not what it says: that is read from the API. */
export interface IHubSpotConversationNewMessageEvent {
  subscriptionType: 'conversation.newMessage'
  portalId: number
  appId?: number
  occurredAt: number
  /** The thread. */
  objectId: number | string
  messageId: string
  messageType?: 'MESSAGE' | 'COMMENT' | 'WELCOME_MESSAGE'
  /** 0 the first time, and one more each time HubSpot sends the event again. */
  attemptNumber?: number
}

export interface IHubSpotUnknownEvent {
  subscriptionType: string
  [key: string]: unknown
}

/** A message as the Conversations API returns it. */
export interface IHubSpotConversationMessage {
  id: string
  conversationsThreadId: string
  /** Only a `MESSAGE` has direction, channel and text to answer. */
  type: string
  direction?: 'INCOMING' | 'OUTGOING'
  channelId?: string
  channelAccountId?: string
  text?: string
  richText?: string
  senders?: IHubSpotSenderActor[]
  attachments?: IHubSpotAttachment[]
}

export interface IHubSpotSenderActor {
  actorId?: string
  name?: string
}

/** A file. The other kinds of attachment (a location, quick replies) have no `url`. */
export interface IHubSpotAttachment {
  fileId?: string
  name?: string
  url?: string
}
