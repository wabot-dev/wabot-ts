import { emailAddressOf, EmailSender, prepareEmail, recipients } from '@/feature/email'
import type { IEmailMessage, IEmailSent } from '@/feature/email'

/**
 * An `EmailSender` that sends nothing and keeps what it was given, checked
 * and with its text part, as a real sender would send it.
 *
 * ```typescript
 * const mail = new TestEmailSender()
 * const harness = createChatBotHarness({ mindset, register: [[EmailSender, mail]] })
 * …
 * assert.equal(mail.last()?.subject, 'Tu demo')
 * ```
 */
export class TestEmailSender extends EmailSender {
  /** Every email sent, in order. */
  readonly sent: (IEmailMessage & { text: string })[] = []
  private failures: Error[] = []

  override async send(message: IEmailMessage): Promise<IEmailSent> {
    const email = prepareEmail(message)
    const failure = this.failures.shift()
    if (failure) throw failure
    this.sent.push(email)
    return {
      messageId: `<test-${this.sent.length}@wabot.test>`,
      accepted: recipients(email).map(emailAddressOf),
      rejected: [],
    }
  }

  /** The last email sent. */
  last(): (IEmailMessage & { text: string }) | undefined {
    return this.sent.at(-1)
  }

  /** The emails sent to `address` (to, cc or bcc). */
  to(address: string): (IEmailMessage & { text: string })[] {
    const wanted = address.toLowerCase()
    return this.sent.filter((email) =>
      recipients(email).some((r) => emailAddressOf(r).toLowerCase() === wanted),
    )
  }

  /** The next send throws `error` (e.g. an `SmtpError`), once per call. */
  failNext(error: Error): this {
    this.failures.push(error)
    return this
  }

  clear(): void {
    this.sent.length = 0
    this.failures = []
  }
}
