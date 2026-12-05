/** `ana@acme.com`, or with a display name: `{ name: 'Ana Ruiz', address: 'ana@acme.com' }`. */
export type IEmailAddress = string | { name?: string; address: string }

export interface IEmailMessage {
  from: IEmailAddress
  to: IEmailAddress | IEmailAddress[]
  cc?: IEmailAddress | IEmailAddress[]
  bcc?: IEmailAddress | IEmailAddress[]
  replyTo?: IEmailAddress | IEmailAddress[]
  subject: string
  /** The body as HTML. */
  html?: string
  /** The plain-text part. Made from `html` when left out. */
  text?: string
  /** Extra headers, e.g. `List-Unsubscribe`. */
  headers?: Record<string, string>
}

/** What the mail server answered. */
export interface IEmailSent {
  /** The `Message-ID` the server gave the email, when it says. */
  messageId?: string
  /** Recipients the server accepted. */
  accepted: string[]
  /** Recipients the server refused (the rest were sent). */
  rejected: string[]
}
