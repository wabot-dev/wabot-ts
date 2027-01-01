import assert from 'node:assert/strict'
import test from 'node:test'
import { isWorthAnotherModel } from './isWorthAnotherModel'

test('another model is tried unless the request or the key is wrong', () => {
  const worth = (status: number) => isWorthAnotherModel({ status })
  assert.deepEqual([403, 404, 429, 500, 529].map(worth), [true, true, true, true, true])
  assert.deepEqual([400, 401, 413, 422].map(worth), [false, false, false, false])
  assert.equal(isWorthAnotherModel({ response: { status: 404 } }), true)
  assert.equal(isWorthAnotherModel({ code: 'ECONNRESET' }), true)
  assert.equal(isWorthAnotherModel(undefined), true)
})
