import test from 'node:test'
import assert from 'node:assert/strict'
import { Logger } from '@/core/logger'
import { OutboundCallIntents } from '@/feature/voice-call'
import { TwilioAccountRegistry } from './TwilioAccountRegistry'
import { TwilioCallService } from './TwilioCallService'
import { TwilioVoiceConfig } from './TwilioVoiceConfig'

function setup() {
  const config = new TwilioVoiceConfig({
    publicBaseUrl: 'https://host',
    accountSid: 'ACxxx',
    authToken: 'token',
    fromNumber: '+15550000000',
  })
  const accounts = new TwilioAccountRegistry()
  // Two accounts, each with its own caller-ID number and credentials.
  accounts.register({ accountSid: 'AC_one', authToken: 'tok_one', numbers: ['+15550000000'] })
  accounts.register({ accountSid: 'AC_two', authToken: 'tok_two', numbers: ['+15551112222'] })

  let capturedIntent: { greeting?: string } | undefined
  const taken: string[] = []
  const intents = {
    create: (intent: { greeting?: string }) => {
      capturedIntent = intent
      return 'INTENT1'
    },
    take: (id: string) => void taken.push(id),
  }

  const service = new TwilioCallService(config, intents as unknown as OutboundCallIntents, accounts)
  let created:
    { to: string; from: string; url: string; accountSid: string; authToken: string } | undefined
  ;(service as unknown as { createCall: (p: any) => Promise<{ sid: string }> }).createCall = async (
    p,
  ) => {
    created = p
    return { sid: 'CA123' }
  }

  return { service, getIntent: () => capturedIntent, getCreated: () => created, taken }
}

// Consent is the application's responsibility — the service just dials.
test.describe('TwilioCallService.initiate', () => {
  test('normalizes the number, dials from the default account, and returns the sid', async () => {
    const { service, getIntent, getCreated } = setup()

    const result = await service.initiate({ to: '+57 300 111 2233', greeting: 'Saluda' })

    assert.deepEqual(getIntent(), { greeting: 'Saluda', voice: undefined })
    assert.equal(getCreated()?.to, '+573001112233')
    assert.equal(getCreated()?.from, '+15550000000')
    assert.equal(getCreated()?.accountSid, 'AC_one')
    assert.equal(getCreated()?.authToken, 'tok_one')
    assert.equal(getCreated()?.url, 'https://host/voice/twilio/incoming?intent=INTENT1')
    assert.deepEqual(result, { callId: 'CA123', to: '+573001112233' })
  })

  test("dials from an explicit number with that account's credentials", async () => {
    const { service, getCreated } = setup()
    await service.initiate({ to: '+573001112233', from: '+15551112222' })
    assert.equal(getCreated()?.from, '+15551112222')
    assert.equal(getCreated()?.accountSid, 'AC_two')
    assert.equal(getCreated()?.authToken, 'tok_two')
  })

  test('rejects a from-number that belongs to no registered account', async () => {
    const { service } = setup()
    await assert.rejects(
      () => service.initiate({ to: '+573001112233', from: '+15559998888' }),
      /No Twilio account registered/,
    )
  })

  test('a call that Twilio does not take leaves no intent', async () => {
    const { service, taken } = setup()
    ;(service as any).createCall = async () => {
      throw new Error('Twilio call create failed: 400')
    }
    await assert.rejects(service.initiate({ to: '+573001112233' }), /create failed/)
    assert.deepEqual(taken, ['INTENT1'])
  })

  test('logs no phone number', async (t) => {
    const logged: unknown[] = []
    t.mock.method(Logger.prototype, 'info', (...args: unknown[]) => void logged.push(args))
    const { service } = setup()
    await service.initiate({ to: '+573001112233' })
    assert.match(JSON.stringify(logged), /CA123/)
    assert.doesNotMatch(JSON.stringify(logged), /3001112233|5550000000/)
  })
})
