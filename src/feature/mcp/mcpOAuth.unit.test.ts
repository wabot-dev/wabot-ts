import assert from 'node:assert/strict'
import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { after, before, describe } from 'node:test'

import jwt from 'jsonwebtoken'

import { Auth } from '@/core/auth'
import { description } from '@/core/description'
import { tools } from '@/feature/tool'
import { createMcpHarness, McpHarness } from '@/testing'
import {
  authorizationServerMetadataUrls,
  McpAccessToken,
  McpOAuthConfig,
  mcpScopes,
  mcpServer,
} from '.'

const RESOURCE = 'https://mcp.example.test/mcp'
const METADATA_URL = 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp'

function rsaKey(): { privateKey: KeyObject; publicKey: KeyObject } {
  return generateKeyPairSync('rsa', { modulusLength: 2048 })
}

const signing = rsaKey()
const stranger = rsaKey()

/** A fake authorization server: RFC 8414 metadata and a JWKS with one key. */
let authServer: Server
let issuer: string
let metadataHits = 0

@tools()
class AccountTools {
  constructor(
    private auth: Auth<{ sub: string }>,
    private token: McpAccessToken,
  ) {}

  @description('Who is calling')
  whoAmI() {
    return `${this.auth.require().sub} via ${this.token.clientId}`
  }

  @description('Cancel an order')
  @mcpScopes('orders:write')
  cancelOrder() {
    return 'cancelled'
  }
}

@mcpServer({ tools: [AccountTools], oauth: { requiredScopes: ['mcp:use'] } })
class SecureMcpServer {}

let harness: McpHarness

function token(
  claims: Record<string, unknown> = {},
  options: { key?: KeyObject; kid?: string; algorithm?: jwt.Algorithm; expiresIn?: number } = {},
): string {
  return jwt.sign(
    { sub: 'user-1', client_id: 'claude', scope: 'mcp:use', ...claims },
    options.key ?? signing.privateKey,
    {
      algorithm: options.algorithm ?? 'RS256',
      keyid: options.kid ?? 'k1',
      issuer,
      audience: RESOURCE,
      expiresIn: options.expiresIn ?? 300,
    },
  )
}

const bearer = (value: string) => harness.withHeaders({ Authorization: `Bearer ${value}` })

before(async () => {
  authServer = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/.well-known/oauth-authorization-server') {
      metadataHits++
      res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/jwks` }))
    } else if (req.url === '/jwks') {
      const jwk = signing.publicKey.export({ format: 'jwk' })
      res.end(JSON.stringify({ keys: [{ ...jwk, kid: 'k1', alg: 'RS256', use: 'sig' }] }))
    } else {
      res.statusCode = 404
      res.end('{}')
    }
  })
  await new Promise<void>((resolve) => authServer.listen(0, '127.0.0.1', resolve))
  issuer = `http://127.0.0.1:${(authServer.address() as AddressInfo).port}`

  harness = await createMcpHarness({
    servers: [SecureMcpServer],
    register: [[McpOAuthConfig, { resource: RESOURCE, authorizationServers: [issuer] }]],
  })
})

after(async () => {
  await harness.close()
  await new Promise((resolve) => authServer.close(resolve))
})

test('publishes the protected-resource metadata', async () => {
  const res = await fetch(new URL('/.well-known/oauth-protected-resource/mcp', harness.url))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('access-control-allow-origin'), '*')
  assert.deepEqual(await res.json(), {
    resource: RESOURCE,
    authorization_servers: [issuer],
    scopes_supported: ['mcp:use', 'orders:write'],
    bearer_methods_supported: ['header'],
    resource_name: 'SecureMcpServer',
  })
})

describe('without a valid token', () => {
  test('a request without a token gets 401 with the metadata URL and the scopes', async () => {
    const res = await harness.request('tools/list')
    assert.equal(res.status, 401)
    assert.equal(
      res.headers.get('www-authenticate'),
      `Bearer scope="mcp:use", resource_metadata="${METADATA_URL}"`,
    )
    assert.equal(res.body.error.code, -32000)
    assert.equal(res.body.error.data.httpStatus, 401)
  })

  test('notifications and malformed bodies are refused before anything else', async () => {
    const notification = await harness.raw({ jsonrpc: '2.0', method: 'notifications/cancelled' })
    assert.equal(notification.status, 401)
    const malformed = await harness.raw({ nope: true })
    assert.equal(malformed.status, 401)
  })

  for (const [name, make] of [
    [
      'a token for another audience',
      () =>
        jwt.sign({ sub: 'x', scope: 'mcp:use' }, signing.privateKey, {
          algorithm: 'RS256',
          keyid: 'k1',
          issuer,
          audience: 'https://other.test',
        }),
    ],
    ['an expired token', () => token({}, { expiresIn: -120 })],
    [
      'a token from an untrusted issuer',
      () =>
        jwt.sign({ sub: 'x', scope: 'mcp:use' }, signing.privateKey, {
          algorithm: 'RS256',
          keyid: 'k1',
          issuer: 'https://evil.test',
          audience: RESOURCE,
        }),
    ],
    ['a token signed with another key', () => token({}, { key: stranger.privateKey })],
    ['a token with an unknown key id', () => token({}, { kid: 'k9' })],
    ['an HS256 token', () => token({}, { key: undefined, algorithm: 'HS256' } as any)],
    ['something that is not a JWT', () => 'opaque-token'],
  ] as const) {
    test(`${name} gets 401 invalid_token`, async () => {
      let value: string
      try {
        value = make()
      } catch {
        // jsonwebtoken refuses to sign HS256 with an RSA key: hand-roll one.
        value = jwt.sign({ sub: 'x', iss: issuer, aud: RESOURCE }, 'secret', { algorithm: 'HS256' })
      }
      const res = await bearer(value).request('tools/list')
      assert.equal(res.status, 401, name)
      assert.match(res.headers.get('www-authenticate')!, /error="invalid_token"/)
      assert.match(res.headers.get('www-authenticate')!, /resource_metadata=/)
      assert.equal(res.body.error.data.error, 'invalid_token')
    })
  }

  test('a token without the required scope gets 403 insufficient_scope', async () => {
    const res = await bearer(token({ scope: 'other' })).request('tools/list')
    assert.equal(res.status, 403)
    assert.match(res.headers.get('www-authenticate')!, /error="insufficient_scope"/)
    assert.match(res.headers.get('www-authenticate')!, /scope="mcp:use"/)
  })
})

describe('with a valid token', () => {
  test('tools read the caller from Auth and McpAccessToken', async () => {
    const result = await bearer(token()).callTool('whoAmI')
    assert.deepEqual(result.content, [{ type: 'text', text: 'user-1 via claude' }])
  })

  test('answers are private to the caller: shared caches must not reuse them', async () => {
    const res = await bearer(token()).request('tools/list')
    assert.equal(res.body.result.cacheScope, 'private')
  })

  test('the scope claim may also be an scp array', async () => {
    const result = await bearer(token({ scope: undefined, scp: ['mcp:use'] })).callTool('whoAmI')
    assert.equal(result.isError, undefined)
  })

  test('a tool scope missing from the token asks to step up with every scope it needs', async () => {
    const res = await bearer(token()).request('tools/call', { name: 'cancelOrder', arguments: {} })
    assert.equal(res.status, 403)
    assert.equal(
      res.headers.get('www-authenticate'),
      `Bearer error="insufficient_scope", scope="mcp:use orders:write", resource_metadata="${METADATA_URL}", error_description="The access token lacks a scope this operation requires"`,
    )

    const result = await bearer(token({ scope: 'mcp:use orders:write' })).callTool('cancelOrder')
    assert.deepEqual(result.content, [{ type: 'text', text: 'cancelled' }])
  })

  test('the authorization server metadata is discovered once and cached', async () => {
    const before = metadataHits
    await bearer(token()).callTool('whoAmI')
    await bearer(token()).callTool('whoAmI')
    assert.equal(metadataHits, before)
  })
})

describe('configuration', () => {
  test('refuses a resource that is not https (except localhost) or is missing', async () => {
    @mcpServer({
      path: '/plain',
      oauth: { resource: 'http://mcp.example.test/mcp', authorizationServers: ['x'] },
    })
    class PlainHttp {}
    await assert.rejects(createMcpHarness({ servers: [PlainHttp] }), /must be an https URL/)

    @mcpServer({ path: '/none', oauth: { authorizationServers: ['x'] } })
    class NoResource {}
    await assert.rejects(createMcpHarness({ servers: [NoResource] }), /set the resource/)
  })

  test('metadata URLs follow RFC 8414 and OpenID discovery, path-aware', () => {
    assert.deepEqual(authorizationServerMetadataUrls('https://auth.test'), [
      'https://auth.test/.well-known/oauth-authorization-server',
      'https://auth.test/.well-known/openid-configuration',
    ])
    assert.deepEqual(authorizationServerMetadataUrls('https://auth.test/tenant1'), [
      'https://auth.test/.well-known/oauth-authorization-server/tenant1',
      'https://auth.test/.well-known/openid-configuration/tenant1',
      'https://auth.test/tenant1/.well-known/openid-configuration',
    ])
  })

  test('verifyToken replaces JWT validation (opaque tokens)', async () => {
    @tools()
    class EchoTools {
      constructor(private auth: Auth<{ sub: string }>) {}
      @description('Echo the caller')
      echo() {
        return this.auth.require().sub
      }
    }
    @mcpServer({
      path: '/opaque',
      tools: [EchoTools],
      oauth: {
        resource: 'https://mcp.example.test/opaque',
        authorizationServers: ['https://auth.test'],
        verifyToken: async (value) => {
          if (value !== 'good') throw new Error('inactive token')
          return { sub: 'introspected' }
        },
      },
    })
    class OpaqueServer {}
    const opaque = await createMcpHarness({ servers: [OpaqueServer] })
    try {
      const ok = await opaque.withHeaders({ Authorization: 'Bearer good' }).callTool('echo')
      assert.deepEqual(ok.content, [{ type: 'text', text: 'introspected' }])
      const bad = await opaque.withHeaders({ Authorization: 'Bearer bad' }).request('tools/list')
      assert.equal(bad.status, 401)
      assert.match(bad.headers.get('www-authenticate')!, /error_description="inactive token"/)
    } finally {
      await opaque.close()
    }
  })
})
