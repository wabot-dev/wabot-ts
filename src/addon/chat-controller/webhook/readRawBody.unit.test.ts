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

test('a body that is too big is refused, without keeping it', async () => {
  let given = 0
  async function* endless() {
    for (;;) {
      given++
      yield Buffer.alloc(1024 * 1024)
    }
  }
  const tooBig = { httpCode: 413 }
  await assert.rejects(readRawBody(Readable.from(endless()) as IncomingMessage), tooBig)
  assert.ok(given < 30, `${given} MB were read`)
  const announced = Object.assign(Readable.from([]), { headers: { 'content-length': '99999999' } })
  await assert.rejects(readRawBody(announced as unknown as IncomingMessage), tooBig)
})
