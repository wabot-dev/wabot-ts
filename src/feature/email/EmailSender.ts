import { CustomError } from '@/core/error'
import { htmlToText } from './htmlToText'
import type { IEmailAddress, IEmailMessage, IEmailSent } from './IEmailMessage'

/**
 * Sends email. Inject it; what sends is configured once: `SMTP_URL` makes the
 * runner use `SmtpEmailSender` (`@wabot-dev/framework/smtp`), an app can
 * register its own, and tests register `TestEmailSender`.
 */
export class EmailSender {
  /** Send one email. The text part is made from the HTML when left out. */
  async send(_message: IEmailMessage): Promise<IEmailSent> {
    throw new CustomError({
      httpCode: 503,
      code: 'EMAIL_NOT_CONFIGURED',
      message:
        'No EmailSender is configured: set SMTP_URL (and install nodemailer), or register one with container.register(EmailSender, …)',
      humanMessage: 'The app cannot send email yet: the admin must configure it',
    })
  }
}

/** A message ready to send: checked, with its text part. */
export type IPreparedEmail = IEmailMessage & { text: string }

/**
 * Check a message and fill its text part. Every sender calls it: a line
 * break in the subject, a header or a display name would let whoever wrote
 * that value add headers (another recipient), so it is refused.
 */
export function prepareEmail(message: IEmailMessage): IPreparedEmail {
  if (!message.html && !message.text) {
    throw new CustomError({ httpCode: 400, message: 'An email needs html or text' })
  }
  if (recipients(message).length === 0) {
    throw new CustomError({ httpCode: 400, message: 'An email needs a recipient' })
  }
  oneLine('subject', message.subject)
  for (const address of [message.from, ...recipients(message), ...list(message.replyTo)]) {
    if (typeof address === 'string') oneLine('address', address)
    else {
      oneLine('address', address.address)
      if (address.name !== undefined) oneLine('display name', address.name)
    }
  }
  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (!/^[A-Za-z0-9-]+$/.test(name)) {
      throw new CustomError({ httpCode: 400, message: `'${name}' is not a header name` })
    }
    oneLine(`header ${name}`, value)
  }
  return { ...message, text: message.text ?? htmlToText(message.html!) }
}

/** `to`, `cc` and `bcc`, flat. */
export function recipients(message: IEmailMessage): IEmailAddress[] {
  return [...list(message.to), ...list(message.cc), ...list(message.bcc)]
}

/** The address alone, from either form. */
export function emailAddressOf(address: IEmailAddress): string {
  return typeof address === 'string' ? address : address.address
}

function list(value: IEmailAddress | IEmailAddress[] | undefined): IEmailAddress[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}

function oneLine(what: string, value: string): void {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) {
    throw new CustomError({ httpCode: 400, message: `The ${what} of an email must be one line` })
  }
}
