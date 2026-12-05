import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { CustomError } from '@/core/error'
import { TestEmailSender } from '@/testing/TestEmailSender'
import { EmailSender, htmlToText, prepareEmail } from '.'

describe('htmlToText', () => {
  test('links, blocks, lists and entities; no head, styles or hidden preheader', () => {
    const html = `<html><head><title>T</title><style>p{color:red}</style></head><body>
      <div style="display:none;max-height:0">Preheader</div>
      <h1>Hola&nbsp;Ana</h1>
      <p>Mira <a href="https://acme.test/demo?a=1&amp;b=2">la demo</a> &amp; responde.</p>
      <ul><li>Uno</li><li>Dos</li></ul>
      <p><a href="https://acme.test">https://acme.test</a><br>Gracias &#8212; Bob</p>
    </body></html>`
    assert.equal(
      htmlToText(html),
      [
        'Hola Ana',
        '',
        'Mira la demo (https://acme.test/demo?a=1&b=2) & responde.',
        '',
        '- Uno',
        '- Dos',
        '',
        'https://acme.test',
        'Gracias — Bob',
      ].join('\n'),
    )
  })
})

describe('prepareEmail', () => {
  const base = { from: 'bob@acme.test', to: 'ana@x.test', subject: 'Hola', html: '<p>Hola</p>' }

  test('fills the text part from the HTML', () => {
    assert.equal(prepareEmail(base).text, 'Hola')
    assert.equal(prepareEmail({ ...base, text: 'mine' }).text, 'mine')
  })

  test('a line break in a subject, a name or a header is refused: it would add headers', () => {
    const refused = (message: object) =>
      assert.throws(
        () => prepareEmail({ ...base, ...message } as any),
        (err: unknown) => err instanceof CustomError && err.httpCode === 400,
      )
    refused({ subject: 'Hola\r\nBcc: all@x.test' })
    refused({ to: { name: 'Ana\nBcc: x@x.test', address: 'ana@x.test' } })
    refused({ headers: { 'X-Note': 'a\r\nb' } })
    refused({ headers: { 'Bad Name': 'x' } })
    refused({ html: undefined })
    refused({ to: [] })
  })
})

test('no sender configured: a 503 that says what to set', async () => {
  await assert.rejects(
    new EmailSender().send({ from: 'a@x.test', to: 'b@x.test', subject: 's', text: 't' }),
    (err: unknown) =>
      err instanceof CustomError && err.httpCode === 503 && /SMTP_URL/.test(err.message),
  )
})

test('TestEmailSender keeps what was sent, and can fail on purpose', async () => {
  const mail = new TestEmailSender()
  const sent = await mail.send({
    from: { name: 'Bob', address: 'bob@acme.test' },
    to: ['ana@x.test'],
    bcc: 'boss@acme.test',
    subject: 'Demo',
    html: '<p>Hola <b>Ana</b></p>',
  })
  assert.deepEqual(sent.accepted, ['ana@x.test', 'boss@acme.test'])
  assert.equal(mail.last()?.text, 'Hola Ana')
  assert.equal(mail.to('BOSS@acme.test').length, 1)
  mail.failNext(new Error('down'))
  await assert.rejects(
    mail.send({ from: 'a@x.test', to: 'b@x.test', subject: 's', text: 't' }),
    /down/,
  )
  assert.equal(mail.sent.length, 1)
})
