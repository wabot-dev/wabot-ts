import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before, describe } from 'node:test'

import express from 'express'

import { LocalUploadStore } from '@/addon/upload/LocalUploadStore'
import { MemoryUploadStore } from '@/addon/upload/MemoryUploadStore'
import { Env } from '@/core/env'
import { CustomError } from '@/core/error'
import { container } from '@/core/injection'
import { Secrets } from '@/core/secrets'
import { mountUploads } from './mountUploads'
import { UPLOAD_ROUTE, Uploads } from './Uploads'
import { UploadStore } from './UploadStore'

function envWith(vars: Record<string, string>): Env {
  return {
    requireString: (name: string, options?: { default?: string }) =>
      vars[name] ?? options?.default ?? '',
  } as unknown as Env
}

/** The first bytes of every .xlsx (a zip archive). */
const XLSX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(200)])
const CSV = Buffer.from('nombre,correo\nAna,ana@example.com\n')

describe('Uploads', () => {
  const vars = { WABOT_SECRETS_KEY: randomBytes(32).toString('base64'), WABOT_PUBLIC_URL: '' }
  const env = envWith(vars)
  const child = container.createChildContainer()
  child.registerInstance(Env, env)
  child.registerInstance(Secrets, new Secrets(env))
  child.registerInstance(UploadStore, new MemoryUploadStore())
  const uploads = child.resolve(Uploads)
  let server: Server

  before(async () => {
    const app = express()
    mountUploads(app, child)
    server = createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    vars.WABOT_PUBLIC_URL = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  })
  after(() => new Promise<void>((resolve) => server.close(() => resolve())))

  const put = (url: string, body: Buffer, headers: Record<string, string> = {}) =>
    fetch(url, { method: 'PUT', body: new Uint8Array(body), headers })

  test('a link takes one file, which only its owner reads, for its purpose', async () => {
    const ticket = await uploads.create({
      owner: 'ana',
      purpose: 'import',
      accept: ['XLSX', '.csv'],
    })
    assert.ok(ticket.url.startsWith(`${vars.WABOT_PUBLIC_URL}${UPLOAD_ROUTE}/`))
    assert.deepEqual(ticket.accept, ['.xlsx', '.csv'])
    assert.equal(await uploads.find(ticket.id, { owner: 'ana' }), undefined)

    // curl -T sends no name: the bytes tell it is a spreadsheet.
    const res = await put(ticket.url, XLSX)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { received: true, name: 'archivo.xlsx', size: XLSX.length })

    const { file, bytes } = await uploads.read(ticket.id, { owner: 'ana', purpose: 'import' })
    assert.equal(file.name, 'archivo.xlsx')
    assert.deepEqual(bytes, XLSX)
    assert.equal(await uploads.find(ticket.id, { owner: 'luis' }), undefined)
    assert.equal(await uploads.find(ticket.id, { owner: 'ana', purpose: 'avatar' }), undefined)
    await assert.rejects(
      uploads.read(ticket.id, { owner: 'luis' }),
      (error: CustomError) => error.httpCode === 404 && error.code === 'UPLOAD_NOT_RECEIVED',
    )

    const again = await put(ticket.url, XLSX)
    assert.equal(again.status, 409)
    assert.equal((await again.json()).code, 'UPLOAD_LINK_USED')
  })

  test('the name comes from X-File-Name, the path curl -T appends, or ?name=', async () => {
    const first = await uploads.create({ owner: 'ana', purpose: 'import' })
    assert.ok(first.url.endsWith('/'))
    await put(first.url, CSV, { 'X-File-Name': encodeURIComponent('Clientes 2026 ñ.csv') })
    assert.equal((await uploads.find(first.id, { owner: 'ana' }))?.name, 'Clientes 2026 ñ.csv')

    // curl -T "Lista de clientes.csv" "<url>" sends it to <url>Lista%20de%20clientes.csv
    const second = await uploads.create({ owner: 'ana', purpose: 'import' })
    await put(`${second.url}Lista%20de%20clientes.csv`, CSV)
    assert.equal((await uploads.find(second.id, { owner: 'ana' }))?.name, 'Lista de clientes.csv')

    const third = await uploads.create({ owner: 'ana', purpose: 'import' })
    await put(`${third.url}?name=../../lista.csv`, CSV)
    assert.equal((await uploads.find(third.id, { owner: 'ana' }))?.name, 'lista.csv')
  })

  test('refuses other types, renamed files, files too large and empty ones', async () => {
    const csvOnly = await uploads.create({ owner: 'ana', purpose: 'import', accept: ['.csv'] })
    const wrongType = await put(csvOnly.url, XLSX, { 'X-File-Name': 'a.xlsx' })
    assert.equal(wrongType.status, 415)

    const xlsx = await uploads.create({ owner: 'ana', purpose: 'import', accept: ['.xlsx'] })
    const renamed = await put(xlsx.url, CSV, { 'X-File-Name': 'a.xlsx' })
    assert.equal(renamed.status, 415)
    assert.equal(await uploads.find(xlsx.id, { owner: 'ana' }), undefined)

    const small = await uploads.create({ owner: 'ana', purpose: 'import', maxBytes: 10 })
    const tooLarge = await put(small.url, CSV)
    assert.equal(tooLarge.status, 413)
    assert.equal((await tooLarge.json()).code, 'UPLOAD_TOO_LARGE')

    const empty = await uploads.create({ owner: 'ana', purpose: 'import' })
    assert.equal((await put(empty.url, Buffer.alloc(0))).status, 400)
  })

  test('a link that was changed or expired does not work', async () => {
    const ticket = await uploads.create({ owner: 'ana', purpose: 'import' })
    const token = ticket.url.split('/').at(-2)!
    const [body, signature] = token.split('.')
    const grant = JSON.parse(Buffer.from(body!, 'base64url').toString())
    const forged = Buffer.from(JSON.stringify({ ...grant, owner: 'luis' })).toString('base64url')
    const tampered = await put(
      `${vars.WABOT_PUBLIC_URL}${UPLOAD_ROUTE}/${forged}.${signature}`,
      CSV,
    )
    assert.equal(tampered.status, 403)

    const expired = await uploads.create({ owner: 'ana', purpose: 'import', ttlSeconds: -1 })
    const late = await put(expired.url, CSV)
    assert.equal(late.status, 410)
    assert.equal((await late.json()).code, 'UPLOAD_LINK_EXPIRED')
  })

  test('opened in a browser it is a page to pick the file, in the browser language', async () => {
    const ticket = await uploads.create({ owner: 'ana', purpose: 'import', accept: ['.xlsx'] })
    const page = await fetch(ticket.url, { headers: { 'Accept-Language': 'es-CO,es;q=0.9' } })
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-security-policy') ?? '', /connect-src 'self'/)
    const html = await page.text()
    assert.match(html, /Subir un archivo/)
    assert.match(html, /accept="\.xlsx"/)

    const expired = await uploads.create({ owner: 'ana', purpose: 'import', ttlSeconds: -1 })
    const gone = await fetch(expired.url, { headers: { 'Accept-Language': 'en' } })
    assert.equal(gone.status, 410)
    assert.match(await gone.text(), /expired/)
  })

  test('views and pages on other origins may send to it (CORS)', async () => {
    const ticket = await uploads.create({ owner: 'ana', purpose: 'import' })
    const preflight = await fetch(ticket.url, {
      method: 'OPTIONS',
      headers: { Origin: 'https://sandbox.example', 'Access-Control-Request-Method': 'PUT' },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*')
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /X-File-Name/)
  })

  test('without WABOT_SECRETS_KEY no link is made', async () => {
    const bare = container.createChildContainer()
    const noKey = envWith({})
    bare.registerInstance(Env, noKey)
    bare.registerInstance(Secrets, new Secrets(noKey))
    bare.registerInstance(UploadStore, new MemoryUploadStore())
    await assert.rejects(bare.resolve(Uploads).create({ owner: 'ana', purpose: 'import' }))
  })
})

describe('LocalUploadStore', () => {
  let dir: string
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'wabot-uploads-'))
  })
  after(() => rm(dir, { recursive: true, force: true }))

  test('keeps files on disk and sweeps the old ones', async () => {
    const store = new LocalUploadStore(envWith({ WABOT_UPLOADS_DIR: dir }))
    const file = {
      id: '0f8fad5b-d9cb-469f-a165-70867728950e',
      owner: 'ana',
      purpose: 'import',
      name: 'a.csv',
      contentType: 'text/csv',
      size: CSV.length,
      receivedAt: new Date(),
    }
    await store.write(file, CSV)
    assert.deepEqual(await store.stat(file.id), file)
    assert.deepEqual(await store.read(file.id), CSV)
    assert.equal(await store.stat('../../etc/passwd'), undefined)

    assert.equal(await store.sweep(new Date(Date.now() - 60_000)), 0)
    const old = new Date(Date.now() - 2 * 24 * 3600_000)
    await utimes(join(dir, `${file.id}.bin`), old, old)
    assert.equal(await store.sweep(new Date(Date.now() - 24 * 3600_000)), 1)
    assert.equal(await store.stat(file.id), undefined)
  })
})
