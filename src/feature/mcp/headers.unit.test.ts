import assert from 'node:assert/strict'
import test from 'node:test'

import { assertHeaderMatches, decodeMcpHeaderValue } from './headers'
import { McpError } from './McpError'

const isHeaderMismatch = (err: unknown) => err instanceof McpError && err.code === -32020

test('decodes the base64 sentinel and passes plain values through', () => {
  assert.equal(decodeMcpHeaderValue('Mcp-Name', 'get_weather'), 'get_weather')
  assert.equal(decodeMcpHeaderValue('Mcp-Name', '=?base64?SGVsbG8sIOS4lueVjA==?='), 'Hello, 世界')
  assert.equal(decodeMcpHeaderValue('Mcp-Name', '=?base64?IHBhZGRlZCA=?='), ' padded ')
})

test('rejects control characters and malformed base64', () => {
  assert.throws(() => decodeMcpHeaderValue('Mcp-Name', 'add\u0001'), isHeaderMismatch)
  assert.throws(() => decodeMcpHeaderValue('Mcp-Name', 'café'), isHeaderMismatch)
  assert.throws(() => decodeMcpHeaderValue('Mcp-Name', '=?base64?not base64!?='), isHeaderMismatch)
})

test('requires the header when the body has the value, and a match when both exist', () => {
  assert.doesNotThrow(() => assertHeaderMatches('Mcp-Name', undefined, undefined))
  assert.doesNotThrow(() => assertHeaderMatches('Mcp-Method', 'tools/list', 'tools/list'))
  assert.throws(() => assertHeaderMatches('Mcp-Method', undefined, 'tools/list'), isHeaderMismatch)
  assert.throws(
    () => assertHeaderMatches('Mcp-Method', 'tools/call', 'tools/list'),
    isHeaderMismatch,
  )
  assert.throws(
    () => assertHeaderMatches('Mcp-Name', 'x', undefined, { decode: true }),
    isHeaderMismatch,
  )
})
