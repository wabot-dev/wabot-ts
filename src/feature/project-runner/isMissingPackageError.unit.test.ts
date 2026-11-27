import test from 'node:test'
import assert from 'node:assert/strict'
import { isMissingPackageError } from './isMissingPackageError'

const withCode = (message: string, code: string) => Object.assign(new Error(message), { code })

test('recognizes Node, Bun and app-build errors for a missing package', () => {
  const node = withCode(
    "Cannot find package 'openai' imported from /app/node_modules/x.js",
    'ERR_MODULE_NOT_FOUND',
  )
  const bun = {
    code: 'ERR_MODULE_NOT_FOUND',
    message: 'Cannot find package "openai" from "/app/x.js"',
  }
  const bundled = withCode(
    "Cannot find package 'openai': it is an optional dependency of @wabot-dev/framework",
    'ERR_MODULE_NOT_FOUND',
  )
  for (const error of [node, bun, bundled]) {
    assert.equal(isMissingPackageError(error, 'openai'), true)
  }
})

test('matches scoped package names exactly', () => {
  const error = withCode(
    "Cannot find package '@anthropic-ai/sdk' imported from /app/x.js",
    'ERR_MODULE_NOT_FOUND',
  )
  assert.equal(isMissingPackageError(error, '@anthropic-ai/sdk'), true)
  assert.equal(isMissingPackageError(error, 'openai'), false)
})

test('ignores other failures', () => {
  assert.equal(
    isMissingPackageError(
      withCode("Cannot find package 'grammy' imported from /app/x.js", 'ERR_MODULE_NOT_FOUND'),
      'openai',
    ),
    false,
  )
  assert.equal(
    isMissingPackageError(
      withCode("Cannot find module '/app/node_modules/openai/x.js'", 'ERR_MODULE_NOT_FOUND'),
      'openai',
    ),
    false,
  )
  assert.equal(isMissingPackageError(new Error("Cannot find package 'openai'"), 'openai'), false)
  assert.equal(isMissingPackageError('openai', 'openai'), false)
})
