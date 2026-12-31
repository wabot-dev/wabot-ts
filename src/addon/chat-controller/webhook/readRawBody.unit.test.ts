import assert from 'node:assert/strict'
import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import test from 'node:test'

import { readRawBody } from './readRawBody'

test('a letter split between two chunks stays whole', async () => {
  const body = Buffer.from('{"text":"¿qué tal, señor?"}')
  const oneByOne = Readable.from([...body].map((byte) => Buffer.from([byte])))
  assert.equal(await readRawBody(oneByOne as IncomingMessage), body.toString())
})
