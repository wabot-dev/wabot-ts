import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import nodemailer from 'nodemailer'

import { CustomError } from '@/core/error'
import { Secret } from '@/core/secrets'
import {
  emailAddressOf,
  EmailSender,
  type IEmailAddress,
  type IEmailMessage,
  type IEmailSent,
  prepareEmail,
} from '@/feature/email'

/** `tls`: encrypted from the start (port 465). `starttls`: upgraded (587). `none`: localhost only. */
export type SmtpSecurity = 'tls' | 'starttls' | 'none'

export interface ISmtpOptions {
  host: string
  /** Defaults: 465 with `tls`, 587 with `starttls`. */
  port?: number
  /** Defaults to `tls` on port 465 and `starttls` on any other. */
  security?: SmtpSecurity
  username?: string
  password?: string | Secret
  /**
   * For a server someone typed (their own mailbox): refuse private and local
   * addresses and ports that are not mail ports, so the app never reaches
   * into its own network. The address checked is the one connected to.
   */
  publicOnly?: boolean
  /** Connection and greeting timeout. Default 10 s. */
  timeoutMs?: number
}

/** The ports mail servers listen on. */
export const SMTP_PORTS = [25, 465, 587, 2525]

export type SmtpErrorKind = 'auth' | 'connection' | 'tls' | 'rejected' | 'not-public' | 'other'

/**
 * The mail server refused or could not be reached (502). `kind` says what
 * to tell the person: `auth` is a wrong or revoked password.
 */
export class SmtpError extends CustomError {
  constructor(
    message: string,
    readonly kind: SmtpErrorKind,
  ) {
    super({
      httpCode: 502,
      code: `SMTP_${kind.toUpperCase().replace('-', '_')}`,
      message,
      humanMessage: message,
    })
    this.name = 'SmtpError'
  }
}

/**
 * Sends through an SMTP server (Gmail, a provider's relay, the person's own
 * mailbox). Always encrypted, except to localhost (a dev mail catcher).
 * `SMTP_URL` makes the runner register one as the app's `EmailSender`; build
 * one per mailbox for senders each person connects.
 *
 * ```typescript
 * const mailbox = new SmtpEmailSender({
 *   host: 'smtp.gmail.com',
 *   username: 'ana@acme.com',
 *   password: secrets.open(sender.sealedPassword),
 *   publicOnly: true,
 * })
 * await mailbox.verify() // the server took the user and password
 * ```
 */
export class SmtpEmailSender extends EmailSender {
  private readonly port: number
  private readonly security: SmtpSecurity

  constructor(private readonly options: ISmtpOptions) {
    super()
    if (!options.host) throw new Error('SmtpEmailSender: host is required')
    this.security = options.security ?? (options.port === 465 ? 'tls' : 'starttls')
    this.port = options.port ?? (this.security === 'tls' ? 465 : 587)
    if (this.security === 'none' && !isLocalhost(options.host)) {
      throw new Error(
        `SmtpEmailSender: unencrypted SMTP only to localhost, not ${options.host}: use tls or starttls`,
      )
    }
  }

  /**
   * From a URL: `smtps://user:password@smtp.example.com` (tls, 465),
   * `smtp://user:password@smtp.example.com:587` (starttls),
   * `smtp://localhost:1025` (a local mail catcher, unencrypted).
   * User and password are URL-encoded.
   */
  static fromUrl(url: string, options: Partial<ISmtpOptions> = {}): SmtpEmailSender {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('SMTP_URL is not a URL, like smtps://user:password@smtp.example.com')
    }
    if (parsed.protocol !== 'smtp:' && parsed.protocol !== 'smtps:') {
      throw new Error(`SMTP_URL must start with smtp:// or smtps://, not ${parsed.protocol}//`)
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '')
    const security: SmtpSecurity =
      parsed.protocol === 'smtps:' ? 'tls' : isLocalhost(host) ? 'none' : 'starttls'
    return new SmtpEmailSender({
      host,
      port: parsed.port ? Number(parsed.port) : undefined,
      security,
      username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      password: parsed.password ? new Secret(decodeURIComponent(parsed.password)) : undefined,
      ...options,
    })
  }

  /** Connect and sign in without sending: throws a {@link SmtpError} saying what failed. */
  async verify(): Promise<void> {
    const transport = await this.transport()
    try {
      await transport.verify()
    } catch (err) {
      throw this.explain(err)
    } finally {
      transport.close()
    }
  }

  override async send(message: IEmailMessage): Promise<IEmailSent> {
    const email = prepareEmail(message)
    const transport = await this.transport()
    try {
      const info = await transport.sendMail({
        from: address(email.from),
        to: addresses(email.to),
        cc: email.cc === undefined ? undefined : addresses(email.cc),
        bcc: email.bcc === undefined ? undefined : addresses(email.bcc),
        replyTo: email.replyTo === undefined ? undefined : addresses(email.replyTo),
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: email.headers,
      })
      return {
        messageId: info.messageId || undefined,
        accepted: (info.accepted ?? []).map(plainAddress),
        rejected: (info.rejected ?? []).map(plainAddress),
      }
    } catch (err) {
      throw this.explain(err)
    } finally {
      transport.close()
    }
  }

  private async transport() {
    const { host, username, password, timeoutMs = 10_000 } = this.options
    const connectTo = this.options.publicOnly ? await publicAddressOf(host, this.port) : host
    return nodemailer.createTransport({
      host: connectTo,
      port: this.port,
      secure: this.security === 'tls',
      requireTLS: this.security === 'starttls',
      ignoreTLS: this.security === 'none',
      auth:
        username !== undefined
          ? {
              user: username,
              pass: password instanceof Secret ? password.reveal() : (password ?? ''),
            }
          : undefined,
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs * 2,
      // Connected to an address: the certificate is still checked against the name.
      tls: { minVersion: 'TLSv1.2', servername: isIP(host) ? undefined : host },
    })
  }

  private explain(err: unknown): SmtpError {
    if (err instanceof SmtpError) return err
    const { host } = this.options
    const e = err as { code?: string; responseCode?: number; message?: string }
    if (e.code === 'EAUTH' || e.responseCode === 535 || e.responseCode === 534) {
      return new SmtpError(`${host} did not accept the username and password`, 'auth')
    }
    if (['ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'EDNS', 'ECONNREFUSED'].includes(e.code ?? '')) {
      return new SmtpError(
        `Could not connect to ${host}:${this.port}: check the server, the port and the security`,
        'connection',
      )
    }
    if (e.code === 'ETLS') {
      return new SmtpError(
        `The encrypted connection to ${host} failed: try the other security (tls on 465, starttls on 587)`,
        'tls',
      )
    }
    if (e.code === 'EENVELOPE' || e.code === 'EMESSAGE') {
      return new SmtpError(
        `${host} refused the message: ${(e.message ?? '').slice(0, 300)}`,
        'rejected',
      )
    }
    return new SmtpError(
      `The mail server answered: ${(e.message ?? 'error').slice(0, 300)}`,
      'other',
    )
  }
}

/**
 * The public address of a mail server someone typed, or a {@link SmtpError}
 * (`not-public`): a mail port, a name that resolves, and no private, local or
 * link-local address among its addresses.
 */
export async function publicAddressOf(host: string, port: number): Promise<string> {
  if (!SMTP_PORTS.includes(port)) {
    throw new SmtpError(`The port must be a mail port: ${SMTP_PORTS.join(', ')}`, 'not-public')
  }
  let found: { address: string }[]
  try {
    found = isIP(host) ? [{ address: host }] : await lookup(host, { all: true })
  } catch {
    throw new SmtpError(`The server ${host} does not exist`, 'not-public')
  }
  if (found.length === 0 || found.some((a) => isPrivateAddress(a.address))) {
    throw new SmtpError(`${host} is not a public mail server`, 'not-public')
  }
  return found[0]!.address
}

function isLocalhost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}

function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 6) {
    const a = address.toLowerCase()
    if (a.startsWith('::ffff:')) return isPrivateAddress(a.slice(7))
    return (
      a === '::1' || a === '::' || a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe80')
    )
  }
  const [a, b] = address.split('.').map(Number) as [number, number]
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  )
}

function address(value: IEmailAddress): string | { name: string; address: string } {
  return typeof value === 'string' ? value : { name: value.name ?? '', address: value.address }
}

function addresses(value: IEmailAddress | IEmailAddress[]) {
  return (Array.isArray(value) ? value : [value]).map(address)
}

function plainAddress(value: string | { address: string }): string {
  return typeof value === 'string' ? value : emailAddressOf(value)
}
