import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import * as net from 'node:net'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { cmdChannelSocketPath } from './cmdChannelSocketPath'

// A Unix socket path lives in a fixed buffer (104 bytes on macOS, 108 on Linux)
// and Node truncates a longer one without an error: the socket would land outside
// the project, where cleanup misses it and another project's server can answer.
test(
  'cmdChannelSocketPath: the socket lands inside a project deeper than the socket path limit',
  { skip: process.platform === 'win32' },
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'wabot-cmd-socket-'))
    const project = path.join(root, 'a-project-directory-nested-deep-enough'.repeat(3))
    mkdirSync(project, { recursive: true })
    const previousCwd = process.cwd()
    process.chdir(project)
    const server = net.createServer((client) => client.end('pong'))
    try {
      assert.ok(path.resolve(cmdChannelSocketPath()).length > 108, 'the project must be deep')
      mkdirSync(path.dirname(cmdChannelSocketPath()), { recursive: true })

      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(cmdChannelSocketPath(), resolve)
      })
      assert.ok(existsSync(path.join(project, '.wabot/cmd-channel/socket')))

      const reply = await new Promise<string>((resolve, reject) => {
        const client = net.connect(cmdChannelSocketPath())
        let data = ''
        client.on('data', (chunk) => (data += chunk))
        client.on('end', () => resolve(data))
        client.on('error', reject)
      })
      assert.equal(reply, 'pong')
    } finally {
      await new Promise((resolve) => server.close(resolve))
      process.chdir(previousCwd)
      rmSync(root, { recursive: true, force: true })
    }
  },
)
