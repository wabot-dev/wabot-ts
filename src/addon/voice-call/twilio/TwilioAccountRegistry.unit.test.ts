import test from 'node:test'
import assert from 'node:assert/strict'
import { TwilioAccountRegistry } from './TwilioAccountRegistry'

test.describe('TwilioAccountRegistry', () => {
  test('matches a number regardless of formatting', () => {
    const registry = new TwilioAccountRegistry()
    registry.register({ accountSid: 'AC1', authToken: 't1', numbers: ['+1 (555) 111-2222'] })
    assert.equal(registry.accountForNumber('+15551112222')?.accountSid, 'AC1')
  })

  test('picks the owning account among several', () => {
    const registry = new TwilioAccountRegistry()
    registry.register({ accountSid: 'AC1', authToken: 't1', numbers: ['+15551112222'] })
    registry.register({ accountSid: 'AC2', authToken: 't2', numbers: ['+573001112233'] })
    assert.equal(registry.accountForNumber('+573001112233')?.accountSid, 'AC2')
    assert.equal(registry.accountForNumber('+573001112233')?.authToken, 't2')
  })

  test('returns undefined for an unregistered number', () => {
    const registry = new TwilioAccountRegistry()
    registry.register({ accountSid: 'AC1', authToken: 't1', numbers: ['+15551112222'] })
    assert.equal(registry.accountForNumber('+15559990000'), undefined)
  })

  test('registering an account again replaces its token and adds its numbers', () => {
    const registry = new TwilioAccountRegistry()
    registry.register({ accountSid: 'AC1', authToken: 'old', numbers: ['+15551112222'] })
    registry.register({
      accountSid: 'AC1',
      authToken: 'new',
      numbers: ['+15551112222', '+15553334444'],
    })
    assert.equal(registry.accountForNumber('+15551112222')?.authToken, 'new')
    assert.equal(registry.accountForNumber('+15553334444')?.authToken, 'new')
    assert.equal(registry.all().filter((account) => account.accountSid === 'AC1').length, 1)
  })

  test('unregister forgets the account and its numbers', () => {
    const registry = new TwilioAccountRegistry()
    registry.register({ accountSid: 'AC1', authToken: 't1', numbers: ['+15551112222'] })
    assert.equal(registry.unregister('AC1'), true)
    assert.equal(registry.accountForNumber('+15551112222'), undefined)
    assert.equal(registry.unregister('AC1'), false)
  })

  test('ignores accounts missing credentials or numbers', () => {
    const registry = new TwilioAccountRegistry()
    registry.register({ accountSid: '', authToken: 't', numbers: ['+15551112222'] })
    registry.register({ accountSid: 'AC1', authToken: 't1', numbers: [] })
    assert.equal(registry.accountForNumber('+15551112222'), undefined)
  })
})
