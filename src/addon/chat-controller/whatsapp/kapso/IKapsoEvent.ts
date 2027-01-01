export type IKapsoEvent = IKapsoMessageReceivedEvent | IKapsoBatchEvent | IKapsoUnknownEvent

export interface IKapsoUnknownEvent {
  event?: string
  [key: string]: unknown
}

/** What a webhook with buffering on delivers, even for a single message. */
export interface IKapsoBatchEvent {
  type: 'whatsapp.message.received'
  batch: true
  data: IKapsoMessageReceivedEvent[]
}

export interface IKapsoMessageReceivedEvent {
  /** Kapso sends the name of the event in the `X-Webhook-Event` header. */
  event?: 'whatsapp.message.received'
  message: IKapsoIncomingMessage
  conversation: IKapsoConversation
  is_new_conversation?: boolean
  phone_number_id?: string
}

export interface IKapsoIncomingMessage {
  id: string
  timestamp: string
  type: string
  from?: string
  from_user_id?: string
  from_parent_user_id?: string
  username?: string
  text?: { body: string }
}

export interface IKapsoConversation {
  id: string
  contact_name?: string
  phone_number?: string
  business_scoped_user_id?: string
  parent_business_scoped_user_id?: string
  username?: string
  status?: string
  phone_number_id?: string
  kapso?: {
    contact_name?: string
    [key: string]: unknown
  }
}
