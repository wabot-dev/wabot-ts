import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before, describe } from 'node:test'

import { description } from '@/core/description'
import { Env } from '@/core/env'
import { container } from '@/core/injection'
import { mcpScopes, mcpServer } from '@/feature/mcp'
import { tools } from '@/feature/tool'
import {
  createMcpHarness,
  McpHarness,
  McpHarnessError,
  type McpTestClient,
  useMemoryRepositories,
} from '@/testing'
import {
  MCP_TEAM_LANGUAGES,
  MCP_TEAM_MESSAGES,
  mcpTeam,
  McpTeamConfig,
  McpTeammate,
  passkey,
  TeamMember,
} from '.'
import { developmentSigningKey, parseTeamUrl } from './McpTeamConfig'
import { McpTeamSigner } from './McpTeamSigner'
import { TeamMemberRepository } from './members/TeamMemberRepository'
import { TeamMemberRole } from './members/TeamMemberRole'
import { TeamMemberRoleRepository } from './members/TeamMemberRoleRepository'
import './__tests__/TestTeamPages'

useMemoryRepositories()

const ORIGIN = 'https://mcp.example.test'

function pem(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
}

function teamConfig(signingKey = pem()): McpTeamConfig {
  return Object.assign(Object.create(McpTeamConfig.prototype), { url: ORIGIN, signingKey })
}

@tools()
class OrdersTools {
  constructor(private teammate: McpTeammate) {}

  @description('List the orders')
  @mcpScopes('read')
  listOrders() {
    return `orders for ${this.teammate.email}`
  }

  @description('Cancel an order')
  @mcpScopes('cancel')
  cancelOrder() {
    return 'cancelled'
  }

  @description('Who am I')
  whoami() {
    const { id, email, role, teamRole, permissions, timeZone } = this.teammate
    return {
      id,
      email,
      role: role ?? null,
      teamRole: teamRole ?? null,
      permissions,
      ...(timeZone ? { timeZone } : {}),
    }
  }
}

@tools()
class BillingTools {
  @description('List the invoices')
  @mcpScopes('read')
  listInvoices() {
    return 'invoices'
  }
}

@mcpServer({ name: 'pedidos', path: '/pedidos', tools: [OrdersTools] })
@mcpTeam({
  login: [passkey()],
  roles: { lector: ['read'], editor: ['read', 'cancel', 'orders:all'] },
  // A rule about data the tools check themselves with teammate.can(): no tool asks for it.
  permissions: { 'orders:all': 'Sees every order, not only their own' },
})
class OrdersServer {}

@mcpServer({ name: 'facturacion', path: '/facturacion', tools: [BillingTools] })
@mcpTeam({ login: [passkey()], roles: { contador: ['read'] } })
class BillingServer {}

const config = teamConfig()
let harness: McpHarness
let signer: McpTeamSigner
const ids: Record<string, string> = {}

async function addMember(
  key: string,
  data: { teamRole?: 'owner' | 'admin'; roles?: Record<string, string>; timeZone?: string },
): Promise<void> {
  const member = new TeamMember({
    email: `${key}@acme.test`,
    emailCheckedBy: 'admin',
    status: 'active',
    attributes: {},
    ...(data.teamRole ? { teamRole: data.teamRole } : {}),
    ...(data.timeZone ? { timeZone: data.timeZone } : {}),
  })
  await container.resolve(TeamMemberRepository).create(member)
  ids[key] = member.id
  for (const [server, role] of Object.entries(data.roles ?? {})) {
    await container
      .resolve(TeamMemberRoleRepository)
      .create(new TeamMemberRole({ memberId: member.id, server, role }))
  }
}

function tokenFor(key: string, path = '/pedidos', using = signer): string {
  return using.signAccessToken({
    sub: ids[key]!,
    aud: `${ORIGIN}${path}`,
    client_id: 'test-client',
    scope: '',
  })
}

const ADMIN_TOOLS = new Set([
  'inviteTeammate',
  'confirmTeammate',
  'listTeammates',
  'listInvitations',
  'revokeInvitation',
  'setRole',
  'revokeAccess',
  'removeTeammate',
  'setTeamRole',
  'listRoles',
])

/** The app's own tools, without the team administration the framework adds. */
function appTools(names: string[]): string[] {
  return names.filter((name) => !ADMIN_TOOLS.has(name)).sort()
}

function as(key: string, path = '/pedidos') {
  return harness.withHeaders({ Authorization: `Bearer ${tokenFor(key, path)}` })
}

before(async () => {
  harness = await createMcpHarness({
    servers: [OrdersServer, BillingServer],
    register: [[McpTeamConfig, config]],
  })
  signer = new McpTeamSigner(config)
  await addMember('ana', { roles: { pedidos: 'lector' } })
  await addMember('tomas', { roles: { pedidos: 'lector' }, timeZone: 'America/Bogota' })
  await addMember('bob', { roles: { facturacion: 'contador' } })
  await addMember('olga', { teamRole: 'owner' })
  await addMember('adam', { teamRole: 'admin' })
  await addMember('gone', { roles: { pedidos: 'editor' } })
  const gone = (await container.resolve(TeamMemberRepository).find(ids.gone!))!
  gone.remove()
  await container.resolve(TeamMemberRepository).update(gone)
})

after(() => harness.close())

describe('MCP Teams: discovery', () => {
  test('a request without a token gets the challenge that leads to the team', async () => {
    const res = await harness.request('tools/list', {}, { path: '/pedidos' })
    assert.equal(res.status, 401)
    assert.equal(
      res.headers.get('www-authenticate'),
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/pedidos"`,
    )
  })

  test('team servers say their tool list changes (per member)', async () => {
    const discovery = await as('ana').discover({ path: '/pedidos' })
    assert.deepEqual(discovery.capabilities.tools, { listChanged: true })
  })

  test('each server publishes its resource, with the team as authorization server', async () => {
    const res = await harness.raw(undefined, {
      method: 'GET',
      path: '/.well-known/oauth-protected-resource/facturacion',
    })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, {
      resource: `${ORIGIN}/facturacion`,
      authorization_servers: [ORIGIN],
      bearer_methods_supported: ['header'],
      resource_name: 'facturacion',
    })
  })

  test('the team publishes its authorization server metadata at the root', async () => {
    const res = await harness.raw(undefined, {
      method: 'GET',
      path: '/.well-known/oauth-authorization-server',
    })
    assert.equal(res.status, 200)
    assert.equal(res.body.issuer, ORIGIN)
    assert.equal(res.body.jwks_uri, `${ORIGIN}/_teams/jwks`)
    assert.equal(res.body.authorization_endpoint, `${ORIGIN}/_teams/authorize`)
    assert.deepEqual(res.body.code_challenge_methods_supported, ['S256'])
    assert.deepEqual(res.body.token_endpoint_auth_methods_supported, ['none'])
    assert.equal(res.body.client_id_metadata_document_supported, true)
    assert.equal(res.body.authorization_response_iss_parameter_supported, true)
  })

  test('the JWKS carries the signing key under its RFC 7638 thumbprint', async () => {
    const res = await harness.raw(undefined, { method: 'GET', path: '/_teams/jwks' })
    assert.equal(res.status, 200)
    assert.equal(res.body.keys.length, 1)
    const [key] = res.body.keys
    assert.equal(key.kid, signer.kid)
    assert.equal(key.alg, 'ES256')
    assert.equal(key.crv, 'P-256')
    assert.equal(key.d, undefined, 'never the private part')
  })
})

describe('MCP Teams: every request reads the member and their role', () => {
  test('a member sees only the tools their role allows', async () => {
    const names = (await as('ana').listTools({ path: '/pedidos' })).map((t) => t.name)
    assert.deepEqual(names.sort(), ['listOrders', 'whoami'])
  })

  test('tools get the teammate', async () => {
    const result = await as('ana').callTool('whoami', {}, { path: '/pedidos' })
    assert.deepEqual(result.structuredContent ?? JSON.parse((result.content[0] as any).text), {
      id: ids.ana,
      email: 'ana@acme.test',
      role: 'lector',
      teamRole: null,
      permissions: ['read'],
    })
    const orders = await as('ana').callTool('listOrders', {}, { path: '/pedidos' })
    assert.equal((orders.content[0] as any).text, 'orders for ana@acme.test')
  })

  test('tools get the time zone of the browser the member signed in with', async () => {
    const result = await as('tomas').callTool('whoami', {}, { path: '/pedidos' })
    const me = result.structuredContent ?? JSON.parse((result.content[0] as any).text)
    assert.equal(me.timeZone, 'America/Bogota')
  })

  test('a tool the role lacks is refused, saying why, without an OAuth challenge', async () => {
    await assert.rejects(
      as('ana').callTool('cancelOrder', {}, { path: '/pedidos' }),
      (err: McpHarnessError) => {
        assert.equal(err.status, 403)
        assert.match(err.error.message, /your role on this server \('lector'\) lacks cancel/)
        return true
      },
    )
    const res = await as('ana').request(
      'tools/call',
      { name: 'cancelOrder', arguments: {} },
      { path: '/pedidos' },
    )
    assert.equal(res.headers.get('www-authenticate'), null)
  })

  test('a role change applies on the next call, with the same token', async () => {
    const client = as('ana')
    const roles = container.resolve(TeamMemberRoleRepository)
    const assignment = (await roles.findOneByMemberIdAndServer(ids.ana!, 'pedidos'))!
    assignment.change('editor')
    await roles.update(assignment)
    try {
      const names = (await client.listTools({ path: '/pedidos' })).map((t) => t.name)
      assert.ok(names.includes('cancelOrder'))
      const result = await client.callTool('cancelOrder', {}, { path: '/pedidos' })
      assert.equal((result.content[0] as any).text, 'cancelled')
    } finally {
      assignment.change('lector')
      await roles.update(assignment)
    }
  })

  test('a removed member is turned away', async () => {
    const res = await as('gone').request('tools/list', {}, { path: '/pedidos' })
    assert.equal(res.status, 401)
    assert.match(res.headers.get('www-authenticate')!, /error="invalid_token"/)
    assert.match(res.headers.get('www-authenticate')!, /Not a member of this team/)
  })

  test('a member without a role on a server cannot use it', async () => {
    const res = await as('ana', '/facturacion').request('tools/list', {}, { path: '/facturacion' })
    assert.equal(res.status, 401)
    assert.match(res.headers.get('www-authenticate')!, /No access to this server/)
    const names = (await as('bob', '/facturacion').listTools({ path: '/facturacion' })).map(
      (t) => t.name,
    )
    assert.deepEqual(names, ['listInvoices'])
  })

  test('a token for one server does not open another (audience)', async () => {
    const res = await as('bob', '/pedidos').request('tools/list', {}, { path: '/facturacion' })
    assert.equal(res.status, 401)
    assert.match(res.headers.get('www-authenticate')!, /jwt audience invalid/)
  })

  test('a token signed with another key is rejected', async () => {
    const forged = tokenFor('olga', '/pedidos', new McpTeamSigner(teamConfig()))
    const res = await harness
      .withHeaders({ Authorization: `Bearer ${forged}` })
      .request('tools/list', {}, { path: '/pedidos' })
    assert.equal(res.status, 401)
  })

  test('the owner can do everything, on every server, without a role', async () => {
    const pedidos = (await as('olga').listTools({ path: '/pedidos' })).map((t) => t.name)
    assert.deepEqual(appTools(pedidos), ['cancelOrder', 'listOrders', 'whoami'])
    assert.ok(pedidos.includes('inviteTeammate'), 'and administers the team')
    const facturacion = await as('olga', '/facturacion').listTools({ path: '/facturacion' })
    assert.deepEqual(appTools(facturacion.map((t) => t.name)), ['listInvoices'])
  })

  test('the administration tools have titles in MCP_TEAMS_LANGUAGE; the name never changes', async () => {
    const titles = async (agent: McpTestClient, path: string) =>
      Object.fromEntries(
        (await agent.listTools({ path })).map((tool) => [tool.name, tool.title ?? null]),
      )
    const english = await titles(as('olga'), '/pedidos')
    assert.equal(english.inviteTeammate, 'Invite a teammate')
    assert.equal(english.listRoles, 'List roles')
    assert.equal(english.listOrders, null, "the app's tools keep their own titles")

    const spanish = Object.assign(Object.create(McpTeamConfig.prototype), config, {
      language: 'es',
    })
    const es = await createMcpHarness({
      servers: [BillingServer],
      register: [[McpTeamConfig, spanish]],
    })
    try {
      const token = tokenFor('olga', '/facturacion')
      const listed = await titles(
        es.withHeaders({ Authorization: `Bearer ${token}` }),
        '/facturacion',
      )
      assert.equal(listed.inviteTeammate, 'Invitar al equipo')
      assert.equal(listed.removeTeammate, 'Sacar del equipo')
    } finally {
      await es.close()
    }
  })

  test('the owner also has the permissions the app checks itself', async () => {
    const result = await as('olga').callTool('whoami', {}, { path: '/pedidos' })
    const me = result.structuredContent ?? JSON.parse((result.content[0] as any).text)
    assert.ok(me.permissions.includes('orders:all'), JSON.stringify(me.permissions))
  })

  test('listRoles tells the admin what each described permission allows', async () => {
    const result = await as('olga').callTool('listRoles', {}, { path: '/pedidos' })
    const { servers } = result.structuredContent ?? JSON.parse((result.content[0] as any).text)
    const byName = Object.fromEntries(servers.map((server: any) => [server.name, server]))
    assert.deepEqual(byName.pedidos.permissions, {
      'orders:all': 'Sees every order, not only their own',
    })
    assert.deepEqual(byName.pedidos.roles.editor, ['read', 'cancel', 'orders:all'])
    assert.equal(byName.facturacion.permissions, undefined, 'nothing described there')
  })

  test('an admin connects anywhere to manage, but uses tools only through a role', async () => {
    const names = (await as('adam').listTools({ path: '/pedidos' })).map((t) => t.name)
    assert.deepEqual(appTools(names), ['whoami'])
    assert.ok(names.includes('setRole'))
    const result = await as('adam').callTool('whoami', {}, { path: '/pedidos' })
    const me = result.structuredContent ?? JSON.parse((result.content[0] as any).text)
    assert.equal(me.teamRole, 'admin')
    assert.deepEqual(me.permissions, ['team:manage'])
  })
})

describe('MCP Teams: configuration', () => {
  test('@mcpTeam checks its options when it is applied', () => {
    assert.throws(
      () => mcpTeam({ login: [], roles: { a: ['x'] } })(class NoLogin {}),
      /at least one way to sign in/,
    )
    assert.throws(
      () => mcpTeam({ login: [passkey()], roles: {} })(class NoRoles {}),
      /at least one role/,
    )
    assert.throws(
      () => mcpTeam({ login: [passkey()], roles: { admin: ['x'] } })(class Reserved {}),
      /'admin' is a team role/,
    )
    assert.throws(
      () => mcpTeam({ login: [passkey(), passkey()], roles: { a: ['x'] } })(class Twice {}),
      /'passkey' appears twice/,
    )
    assert.throws(
      () =>
        mcpTeam({ login: [passkey()], roles: { a: ['x'] }, permissions: { x: ' ' } })(
          class Undescribed {},
        ),
      /say what the permission 'x' allows/,
    )
    assert.throws(
      () =>
        mcpTeam({
          login: [passkey()],
          roles: { a: ['x'] },
          permissions: { 'team:manage': 'Manages the team' },
        })(class Reserved {}),
      /'team:manage' is the team's own permission/,
    )
  })

  test('a server with a team needs an explicit name', async () => {
    @mcpServer({ path: '/unnamed', tools: [BillingTools] })
    @mcpTeam({ login: [passkey()], roles: { contador: ['read'] } })
    class UnnamedServer {}

    await assert.rejects(
      createMcpHarness({ servers: [UnnamedServer], register: [[McpTeamConfig, config]] }),
      /give @mcpServer an explicit name/,
    )
  })

  test('a server cannot have both the oauth option and a team', async () => {
    @mcpServer({
      name: 'both',
      path: '/both',
      tools: [BillingTools],
      oauth: { resource: `${ORIGIN}/both`, authorizationServers: ['https://idp.example.test'] },
    })
    @mcpTeam({ login: [passkey()], roles: { contador: ['read'] } })
    class BothServer {}

    await assert.rejects(
      createMcpHarness({ servers: [BothServer], register: [[McpTeamConfig, config]] }),
      /either the oauth option or a team/,
    )
  })

  test('MCP_TEAMS_URL is an https origin (or localhost) without a path', () => {
    assert.equal(parseTeamUrl('https://mcp.acme.com/'), 'https://mcp.acme.com')
    assert.equal(parseTeamUrl('http://localhost:3000'), 'http://localhost:3000')
    assert.throws(() => parseTeamUrl('http://mcp.acme.com'), /https outside localhost/)
    assert.throws(() => parseTeamUrl('https://mcp.acme.com/teams'), /without path/)
    assert.throws(() => parseTeamUrl('mcp.acme.com'), /must be a URL/)
  })

  test('production requires MCP_TEAMS_URL and MCP_TEAMS_SIGNING_KEY', () => {
    const env = (vars: Record<string, string>) =>
      Object.assign(new Env(), {
        requireString: (name: string, options?: { default?: string }) =>
          vars[name] ?? options?.default ?? '',
      })
    assert.throws(() => new McpTeamConfig(env({ NODE_ENV: 'production' })), /set MCP_TEAMS_URL/)
    assert.throws(
      () => new McpTeamConfig(env({ NODE_ENV: 'production', MCP_TEAMS_URL: ORIGIN })),
      /MCP_TEAMS_SIGNING_KEY is required in production/,
    )
    const key = pem()
    const fromEnv = new McpTeamConfig(
      env({
        NODE_ENV: 'production',
        MCP_TEAMS_URL: `${ORIGIN}/`,
        MCP_TEAMS_SIGNING_KEY: key.replace(/\n/g, '\\n'),
      }),
    )
    assert.equal(fromEnv.url, ORIGIN)
    assert.equal(fromEnv.signingKey, key, 'escaped newlines are restored')
  })

  test('MCP_TEAMS_LANGUAGE picks the built-in texts: en (default) or es', () => {
    const env = (vars: Record<string, string>) =>
      Object.assign(new Env(), {
        requireString: (name: string, options?: { default?: string }) =>
          vars[name] ?? options?.default ?? '',
      })
    assert.equal(new McpTeamConfig(env({})).language, 'en')
    const es = new McpTeamConfig(env({ MCP_TEAMS_LANGUAGE: 'es' }))
    assert.equal(es.messages, MCP_TEAM_MESSAGES.es)
    assert.throws(
      () => new McpTeamConfig(env({ MCP_TEAMS_LANGUAGE: 'fr' })),
      /MCP_TEAMS_LANGUAGE must be one of en, es \(got 'fr'\)/,
    )
    assert.equal(teamConfig().messages, MCP_TEAM_MESSAGES.en, 'a config built in code is English')
  })

  test('every language has a message for every error code', () => {
    const codes = Object.keys(MCP_TEAM_MESSAGES.en.errors).sort()
    for (const language of MCP_TEAM_LANGUAGES) {
      assert.deepEqual(Object.keys(MCP_TEAM_MESSAGES[language].errors).sort(), codes, language)
    }
  })

  test('the confirmation of a registration says how long ago it was, in each language', () => {
    const p = {
      who: 'Ana <ana@acme.test>',
      device: 'Safari on macOS',
      registeredAt: new Date(Date.now() - 5 * 60_000),
      roles: [
        { role: 'lector', server: 'pedidos' },
        { role: 'contador', server: 'facturacion' },
      ],
    }
    assert.equal(
      MCP_TEAM_MESSAGES.en.confirm.teammate(p),
      'Confirm that the passkey registered from Safari on macOS 5 minutes ago is ' +
        'Ana <ana@acme.test>? They will join as lector on pedidos and contador on facturacion.',
    )
    assert.equal(
      MCP_TEAM_MESSAGES.es.confirm.teammate(p),
      '¿Confirmas que la passkey registrada desde Safari on macOS hace 5 minutos es de ' +
        'Ana <ana@acme.test>? Entrará como lector en pedidos y contador en facturacion.',
    )
    assert.match(
      MCP_TEAM_MESSAGES.es.confirm.teammate({ ...p, registeredAt: new Date() }),
      /registrada desde Safari on macOS hace un momento es de/,
    )
  })

  test('outside production, a signing key is generated once and reused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-teams-'))
    try {
      const first = developmentSigningKey(join(dir, 'mcp-teams'))
      const second = developmentSigningKey(join(dir, 'mcp-teams'))
      assert.equal(first, second)
      const file = join(dir, 'mcp-teams', 'signing-key.pem')
      assert.equal(readFileSync(file, 'utf8'), first)
      assert.equal(statSync(file).mode & 0o777, 0o600, 'readable by its owner only')
      assert.doesNotThrow(() => new McpTeamSigner(teamConfig(first)))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('the signing key must be a P-256 private key', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString()
    assert.throws(() => new McpTeamSigner(teamConfig(rsa)), /P-256/)
    assert.throws(() => new McpTeamSigner(teamConfig('not a key')), /not a PEM private key/)
  })
})
