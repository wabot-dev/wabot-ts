---
name: wabot-email
description: Use when a Wabot app sends email — notifications, a sequence to contacts, a message from a person's own mailbox. Covers EmailSender (inject it, send({ from, to, cc, bcc, replyTo, subject, html, text, headers })), the text part made from HTML (htmlToText), header-injection checks (prepareEmail), SMTP through @wabot-dev/framework/smtp (SmtpEmailSender, SMTP_URL picked up by the runner, nodemailer as the app's dependency, tls/starttls, localhost-only plain SMTP for a mail catcher), one SmtpEmailSender per mailbox a person connects (verify, publicOnly against private networks, SmtpError kinds), keeping their passwords sealed (Secrets, see wabot-ops), and TestEmailSender for tests.
---

# Email

The app sends email through one `EmailSender`. What actually sends is configured, never hard-coded: `SMTP_URL` (an SMTP server), a sender the app registers, or `TestEmailSender` in tests.

## Sending

```typescript
import { EmailSender, singleton } from '@wabot-dev/framework'

@singleton()
export class DemoInvitations {
  constructor(private email: EmailSender) {}

  async invite(contact: Contact) {
    await this.email.send({
      from: { name: 'Acme', address: 'hola@acme.com' },
      to: { name: contact.name, address: contact.email },
      subject: 'Tu demo de Acme',
      html: renderInvitation(contact), // your template
      headers: { 'List-Unsubscribe': `<${unsubscribeUrl(contact)}>` },
    })
  }
}
```

- `send` answers `{ messageId?, accepted, rejected }`: recipients the server refused are in `rejected` (the rest were sent); all refused throws.
- **The text part** is made from `html` when `text` is left out (`htmlToText`: links become `label (url)`, blocks become lines, the hidden preheader and `<head>` go away). Pass `text` to write your own.
- **Header injection is refused**: a line break in the subject, a display name, an address or a header value throws a 400 before anything is sent — those values often come from a form or an agent. Header names are letters, digits and `-`.
- Addresses are `'ana@acme.com'` or `{ name, address }`; `to`, `cc`, `bcc` and `replyTo` take one or a list.
- No sender configured: `send` throws a 503 saying to set `SMTP_URL` or register one.

## SMTP — `@wabot-dev/framework/smtp`

Install the SDK in the app: `npm install nodemailer` (an optional peer: apps that send no email never install it).

**One server for the whole app**: set `SMTP_URL` and the runner registers it as the `EmailSender`:

```
SMTP_URL=smtps://hola%40acme.com:app-password@smtp.gmail.com     # tls on 465
SMTP_URL=smtp://apikey:SG.xxxx@smtp.sendgrid.net:587               # starttls
SMTP_URL=smtp://localhost:1025                                     # a local mail catcher (Mailpit), unencrypted
```

User and password are URL-encoded (`@` → `%40`). `smtps://` is TLS from the start; `smtp://` upgrades with STARTTLS and refuses to go on unencrypted. Plain SMTP is allowed only to `localhost`. `SMTP_URL` set without `nodemailer` installed stops the runner naming the package; an `EmailSender` the app registered itself wins over `SMTP_URL`.

**One mailbox per person** (each teammate sends from their own Gmail or company server): build a `SmtpEmailSender` per send with their settings, and keep their password sealed with `Secrets` (`wabot-ops`):

```typescript
import { publicAddressOf, SmtpEmailSender, SmtpError } from '@wabot-dev/framework/smtp'

const mailbox = new SmtpEmailSender({
  host: settings.host, // what the person typed
  port: settings.port, // 465 → tls, other → starttls (or pass security)
  username: settings.username,
  password: secrets.open(sender.sealedPassword, { context: `sender:${sender.id}` }),
  publicOnly: true, // a server someone typed: never this app's own network
})

try {
  await mailbox.verify() // when they connect it: the server took the user and password
} catch (err) {
  if (err instanceof SmtpError && err.kind === 'auth') {
    // explain it in the app's language: for Gmail, an app password is needed
  }
  throw err
}
await mailbox.send({ from: sender.address, to, subject, html })
```

- `publicOnly` resolves the host, refuses private, local and link-local addresses and ports other than 25, 465, 587, 2525, and connects to the address it checked (the certificate is still checked against the name). `publicAddressOf(host, port)` runs the same check, e.g. before saving the settings.
- `SmtpError` is a 502 with `kind`: `auth` (wrong or revoked password), `connection`, `tls` (try the other security), `rejected` (the server refused the message or every recipient), `not-public`, `other`. Its message is in English and also its `humanMessage`; catch it to say it in the app's language.
- `password` takes a `Secret` (preferred: it never prints) or a string. Each send opens and closes its own connection.

## Testing — `TestEmailSender`

```typescript
import { TestEmailSender } from '@wabot-dev/framework/testing'
import { EmailSender } from '@wabot-dev/framework'

const mail = new TestEmailSender()
const harness = await createMcpHarness({ servers: [CrmMcpServer], register: [[EmailSender, mail]] })

await harness.callTool('sendDemoInvitation', { contactId })
assert.equal(mail.last()?.subject, 'Tu demo de Acme')
assert.match(mail.last()!.text, /la demo/) // the text part, made as a real sender makes it
assert.equal(mail.to('ana@x.test').length, 1)

mail.failNext(new SmtpError('smtp.x.test did not accept the username and password', 'auth'))
```

It checks each message as a real sender does (`prepareEmail`), keeps it in `sent` with its text part, and answers every recipient as accepted. `failNext(error)` makes the next send throw; `clear()` empties it.

## Rules

- Inject `EmailSender`; never import `nodemailer` in app code.
- A person's mailbox password is sealed (`Secrets.seal`) the moment it arrives and opened only to send; never log it, never return it from a tool.
- Validate the address the email goes to (`@isEmail()`), and let `prepareEmail` refuse line breaks: never build headers by hand from input.
- Sending to contacts in bulk is the app's responsibility: an unsubscribe link (`List-Unsubscribe`), honouring it, and a daily limit per mailbox: Gmail and other providers cap how many recipients one mailbox reaches a day, and block it past that.
