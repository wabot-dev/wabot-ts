import assert from 'node:assert/strict'
import { createServer, type AddressInfo } from 'node:net'
import test, { after, before, describe } from 'node:test'

import { Secret } from '@/core/secrets'
import { publicAddressOf, SmtpEmailSender, SmtpError } from './SmtpEmailSender'

interface IReceived {
  from: string
  to: string[]
  data: string
}

/** Just enough SMTP for nodemailer: EHLO, AUTH PLAIN, MAIL, RCPT, DATA, QUIT. */
function fakeSmtpServer(credentials: { user: string; pass: string }) {
  const received: IReceived[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let mail: IReceived = { from: '', to: [], data: '' }
    let inData = false
    let buffer = ''
    const send = (line: string) => socket.write(`${line}\r\n`)
    send('220 fake ESMTP')
    socket.on('data', (chunk: string) => {
      buffer += chunk
      let end: number
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        if (inData) {
          if (line === '.') {
            inData = false
            received.push(mail)
            mail = { from: '', to: [], data: '' }
            send('250 OK queued')
          } else {
            mail.data += `${line.startsWith('..') ? line.slice(1) : line}\n`
          }
          continue
        }
        const command = line.slice(0, 4).toUpperCase()
        if (command === 'EHLO') socket.write('250-fake\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n')
        else if (command === 'AUTH') {
          const [, , encoded] = line.split(' ')
          const [, user, pass] = Buffer.from(encoded ?? '', 'base64')
            .toString()
            .split('\u0000')
          send(
            user === credentials.user && pass === credentials.pass
              ? '235 OK'
              : '535 Bad credentials',
          )
        } else if (command === 'MAIL') {
          mail.from = line
          send('250 OK')
        } else if (command === 'RCPT') {
          if (line.includes('nobody@')) send('550 No such user')
          else {
            mail.to.push(line)
            send('250 OK')
          }
        } else if (command === 'DATA') {
          inData = true
          send('354 Go ahead')
        } else if (command === 'QUIT') {
          send('221 Bye')
          socket.end()
        } else send('250 OK')
      }
    })
  })
  return { server, received }
}

const credentials = { user: 'bob@acme.test', pass: 'p:ss@word' }
const fake = fakeSmtpServer(credentials)
let port = 0

before(async () => {
  await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve))
  port = (fake.server.address() as AddressInfo).port
})

after(async () => {
  await new Promise<void>((resolve) => fake.server.close(() => resolve()))
})

const mailbox = (pass = credentials.pass) =>
  new SmtpEmailSender({
    host: '127.0.0.1',
    port,
    security: 'none',
    username: credentials.user,
    password: new Secret(pass),
  })

describe('SmtpEmailSender', () => {
  test('sends the HTML, its text part and the headers', async () => {
    const sent = await mailbox().send({
      from: { name: 'Bob Pérez', address: 'bob@acme.test' },
      to: 'ana@x.test',
      subject: 'Tu demo',
      html: '<p>Hola <a href="https://acme.test/demo">la demo</a></p>',
      headers: { 'List-Unsubscribe': '<https://acme.test/u/1>' },
    })
    assert.deepEqual(sent.accepted, ['ana@x.test'])
    assert.deepEqual(sent.rejected, [])
    assert.ok(sent.messageId)
    const email = fake.received.at(-1)!
    assert.match(email.from, /<bob@acme\.test>/)
    assert.match(email.data, /^Subject: Tu demo$/m)
    assert.match(email.data, /^List-Unsubscribe: <https:\/\/acme\.test\/u\/1>$/m)
    assert.match(email.data, /Content-Type: text\/plain/)
    assert.match(email.data, /Hola la demo \(https:\/\/acme\.test\/demo\)/)
    assert.match(email.data, /Content-Type: text\/html/)
  })

  test('says which recipients were refused; all refused is an error', async () => {
    const sent = await mailbox().send({
      from: 'bob@acme.test',
      to: ['ana@x.test', 'nobody@x.test'],
      subject: 'Hola',
      text: 'Hola',
    })
    assert.deepEqual(sent.accepted, ['ana@x.test'])
    assert.deepEqual(sent.rejected, ['nobody@x.test'])
    await assert.rejects(
      mailbox().send({ from: 'bob@acme.test', to: 'nobody@x.test', subject: 'Hola', text: 'x' }),
      (err: unknown) => err instanceof SmtpError && err.kind === 'rejected',
    )
  })

  test('verify: a wrong password is an auth error, the right one passes', async () => {
    await mailbox().verify()
    await assert.rejects(
      mailbox('wrong').verify(),
      (err: unknown) => err instanceof SmtpError && err.kind === 'auth' && err.httpCode === 502,
    )
  })

  test('nobody listening is a connection error', async () => {
    const closed = createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const freePort = (closed.address() as AddressInfo).port
    await new Promise<void>((resolve) => closed.close(() => resolve()))
    const sender = new SmtpEmailSender({ host: '127.0.0.1', port: freePort, security: 'none' })
    await assert.rejects(
      sender.verify(),
      (err: unknown) => err instanceof SmtpError && err.kind === 'connection',
    )
  })

  test('fromUrl: the user and password are URL-decoded', async () => {
    const user = encodeURIComponent(credentials.user)
    const pass = encodeURIComponent(credentials.pass)
    await SmtpEmailSender.fromUrl(`smtp://${user}:${pass}@127.0.0.1:${port}`).verify()
    assert.throws(() => SmtpEmailSender.fromUrl('http://smtp.x.test'), /smtp:\/\/ or smtps:\/\//)
    assert.throws(() => SmtpEmailSender.fromUrl('not a url'), /is not a URL/)
    SmtpEmailSender.fromUrl('smtps://u:p@smtp.x.test') // tls on 465
  })

  test('unencrypted only to localhost', () => {
    assert.throws(
      () => new SmtpEmailSender({ host: 'smtp.x.test', security: 'none' }),
      /only to localhost/,
    )
  })

  test('publicOnly refuses a server on this machine before connecting', async () => {
    const sender = new SmtpEmailSender({ host: '127.0.0.1', port: 587, publicOnly: true })
    await assert.rejects(
      sender.verify(),
      (err: unknown) => err instanceof SmtpError && err.kind === 'not-public',
    )
  })
})

describe('publicAddressOf', () => {
  const notPublic = (host: string, port = 587) =>
    assert.rejects(
      publicAddressOf(host, port),
      (err: unknown) => err instanceof SmtpError && err.kind === 'not-public',
    )

  test('mail ports only, and no private, local or link-local address', async () => {
    await notPublic('93.184.216.34', 22)
    await notPublic('10.0.0.5')
    await notPublic('192.168.1.10')
    await notPublic('169.254.169.254')
    await notPublic('::1')
    await notPublic('localhost')
    assert.equal(await publicAddressOf('93.184.216.34', 465), '93.184.216.34')
  })
})
