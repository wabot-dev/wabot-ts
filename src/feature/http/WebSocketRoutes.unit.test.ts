import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect } from 'node:net'
import { AddressInfo } from 'node:net'
import test from 'node:test'
import { WebSocket } from 'ws'

import { HttpServerProvider } from './HttpServerProvider'
import { WebSocketRoutes } from './WebSocketRoutes'

test.describe('WebSocketRoutes', () => {
  const provider = new HttpServerProvider()
  const routes = new WebSocketRoutes(provider)
  const opened: string[] = []
  let port: number
  let stopB: () => void

  test.before(async () => {
    routes.add('/a', { maxPayload: 100 }, (ws) => {
      opened.push('a')
      ws.on('error', () => {})
    })
    stopB = routes.add('/b', { maxPayload: 100 }, () => opened.push('b'))
    const server = provider.getHttpServer().listen(0)
    await once(server, 'listening')
    port = (server.address() as AddressInfo).port
  })
  test.after(() => {
    provider.getHttpServer().closeAllConnections()
    provider.getHttpServer().close()
  })

  const open = async (path: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
    await Promise.race([once(ws, 'open'), once(ws, 'error')]).catch(() => {})
    return ws
  }

  const raw = async (target: string) => {
    const socket = connect(port, '127.0.0.1')
    socket.write(
      `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    )
    let answer = ''
    socket.on('data', (data) => (answer += data))
    socket.on('error', () => {})
    await once(socket, 'close')
    return answer.split('\r\n')[0]
  }

  test('gives each connection to its path', async () => {
    const a = await open('/a?x=1')
    const b = await open('/b')
    assert.deepEqual(opened, ['a', 'b'])
    a.terminate()
    b.terminate()
  })

  test('gives what is right under a path to it, unless it has its own', async () => {
    const urls: string[] = []
    const stop = routes.add('/calls/', { maxPayload: 100 }, (_ws, req) => urls.push(req.url!))
    const sockets = [await open('/calls/1?x=/2'), await open('/calls/2')]
    assert.deepEqual(urls, ['/calls/1?x=/2', '/calls/2'])
    for (const target of ['/calls', '/calls/1/2']) assert.match(await raw(target), /404/, target)
    stop()
    assert.match(await raw('/calls/1'), /404/)
    for (const ws of sockets) ws.terminate()
  })

  test('survives targets that are no URL, and closes what nobody serves', async () => {
    for (const target of ['//', '/%', 'http://[', '/other']) {
      assert.match(await raw(target), /404/, target)
    }
    const ws = await open('/a')
    assert.equal(ws.readyState, WebSocket.OPEN)
    ws.terminate()
  })

  test('leaves alone what another listener may take', async () => {
    const server = provider.getHttpServer()
    const other = (_: unknown, socket: any) => socket.end('HTTP/1.1 418 Mine\r\n\r\n')
    server.on('upgrade', other)
    assert.match(await raw('/other'), /418/)
    server.off('upgrade', other)
  })

  test('refuses a path that is taken', () => {
    assert.throws(() => routes.add('/a', { maxPayload: 1 }, () => {}), /\/a: give each one its own/)
  })

  test('closes a connection that sends too much', async () => {
    const ws = await open('/a')
    ws.send('x'.repeat(101))
    const [code] = await once(ws, 'close')
    assert.equal(code, 1009)
  })

  test('stops serving a path', async () => {
    stopB()
    assert.match(await raw('/b'), /404/)
  })
})
