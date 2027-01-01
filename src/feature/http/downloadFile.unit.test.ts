import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { AddressInfo } from 'node:net'
import test from 'node:test'
import { Env } from '@/core/env'
import { downloadFile } from './downloadFile'

const envOf = (values: Record<string, string>) =>
  ({
    requireString: (name: string, options?: { default?: string }) =>
      values[name] ?? options?.default ?? '',
  }) as Env

test.describe('downloadFile', () => {
  const asked: string[] = []
  const server = createServer((req, res) => {
    asked.push(req.url!)
    if (req.url === '/inside') {
      const { port } = server.address() as AddressInfo
      return res.writeHead(302, { location: `http://127.0.0.1:${port}/admin` }).end()
    }
    if (req.url === '/moved') return res.writeHead(302, { location: '/file' }).end()
    if (req.url === '/missing') return res.writeHead(404).end()
    res.end('the file')
  })
  let port: number
  test.before(async () => {
    await once(server.listen(0), 'listening')
    port = (server.address() as AddressInfo).port
  })
  test.after(() => void server.close())
  test.beforeEach(() => void asked.splice(0))

  test('not from the network of the server, whoever chose the address', async () => {
    for (const host of [
      'localhost',
      '127.0.0.1',
      '[::1]',
      '0.0.0.0',
      '2130706433',
      '169.254.1.1',
    ]) {
      const download = downloadFile(`http://${host}:${port}/admin`, envOf({}))
      await assert.rejects(download, /private address .*WABOT_PRIVATE_FILE_HOSTS/, host)
    }
    await assert.rejects(downloadFile('file:///etc/hosts', envOf({})), /cannot be downloaded/)
    assert.deepEqual(asked, [])
  })

  test('from the app itself, and from the hosts that it trusts', async () => {
    const own = envOf({ PORT: String(port) })
    assert.equal(String(await downloadFile(`http://localhost:${port}/file`, own)), 'the file')
    const trusted = envOf({ WABOT_PRIVATE_FILE_HOSTS: 'minio, localhost' })
    assert.equal(String(await downloadFile(`http://localhost:${port}/moved`, trusted)), 'the file')
    await assert.rejects(downloadFile(`http://localhost:${port}/missing`, trusted), /answered 404/)
  })

  test('a redirect does not lead inside', async () => {
    const trusted = envOf({ WABOT_PRIVATE_FILE_HOSTS: 'localhost' })
    await assert.rejects(
      downloadFile(`http://localhost:${port}/inside`, trusted),
      /private address/,
    )
    assert.deepEqual(asked, ['/inside'])
  })

  test('a file that comes in the address itself', async () => {
    assert.equal(String(await downloadFile('data:text/plain,hi', envOf({}))), 'hi')
  })
})
