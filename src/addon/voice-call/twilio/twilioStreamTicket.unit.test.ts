import assert from 'node:assert/strict'
import test from 'node:test'
import { createStreamTicket, isValidStreamTicket } from './twilioStreamTicket'

const call = { callSid: 'CA1', from: '+573001112233', to: '+15551112222' }

test('a ticket is good for its call, and for no other', () => {
  const ticket = createStreamTicket('token', call)
  assert.ok(isValidStreamTicket('token', ticket, call))
  assert.ok(!isValidStreamTicket('other', ticket, call))
  assert.ok(!isValidStreamTicket('token', ticket, { ...call, from: '+573009999999' }))
  assert.ok(!isValidStreamTicket('token', ticket, { ...call, callSid: 'CA2' }))
  assert.ok(!isValidStreamTicket('token', ticket, { ...call, intent: 'i' }))
})

test('a ticket expires, and its date cannot be changed', () => {
  const ticket = createStreamTicket('token', call, 1_000)
  assert.ok(isValidStreamTicket('token', ticket, call, 60_000))
  assert.ok(!isValidStreamTicket('token', ticket, call, 200_000))
  const [, signature] = ticket.split('.')
  assert.ok(!isValidStreamTicket('token', `${Date.now() + 60_000}.${signature}`, call))
})

test('anything else is refused', () => {
  for (const ticket of [undefined, '', 'x', '1.', `${Date.now() + 1000}.x`]) {
    assert.ok(!isValidStreamTicket('token', ticket, call), String(ticket))
  }
})
