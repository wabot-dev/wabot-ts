import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { type Server } from 'node:http'
import test, { after, before, describe } from 'node:test'

import { PreactRenderer } from '@/addon/ui/preact'
import { description } from '@/core/description'
import { Container, container, type DependencyContainer } from '@/core/injection'
import { ExpressProvider } from '@/feature/express'
import { HttpServerProvider } from '@/feature/http'
import { mcpScopes, mcpServer, registerMcpServers } from '@/feature/mcp'
import { tools } from '@/feature/tool'
import { registerUiControllers, UiRendererRegistry } from '@/feature/ui-controller'
import { McpTestClient, useMemoryRepositories } from '@/testing'
import {
  ClientMetadataFetcher,
  mcpTeam,
  McpTeamConfig,
  McpTeamDirectory,
  McpTeammate,
  passkey,
  TeamInvitations,
  TeamRefreshTokenRepository,
} from '.'
import { TestAppPages } from './__tests__/TestAppPages'
import { TestTeamPages } from './__tests__/TestTeamPages'
import { SoftAuthenticator } from './__tests__/softAuthenticator'

useMemoryRepositories()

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
@mcpTeam({ login: [passkey()], roles: { lector: ['read'], editor: ['read', 'cancel'] } })
class OrdersServer {}

@mcpServer({ name: 'facturacion', path: '/facturacion', tools: [BillingTools] })
@mcpTeam({ login: [passkey()], roles: { contador: ['read'] } })
class BillingServer {}

/** Client ID Metadata Documents served from memory: the real fetcher refuses loopback. */
class FakeMetadataFetcher extends ClientMetadataFetcher {
  documents = new Map<string, unknown>()
  override async fetch(url: URL) {
    const document = this.documents.get(url.toString())
    if (!document) throw new Error('not found')
    return { document, maxAge: 3600 }
  }
}

let server: Server
let ORIGIN: string
let scope: DependencyContainer
const fetcher = new FakeMetadataFetcher()

/** A browser: a cookie jar, Fetch Metadata like a real one, redirects left to the test. */
class Browser {
  private cookies = new Map<string, string>()
  readonly authenticator: SoftAuthenticator
  /** What the client helper sends: `Intl.DateTimeFormat().resolvedOptions().timeZone`. */
  timeZone = 'America/Bogota'

  constructor(authenticator?: SoftAuthenticator) {
    this.authenticator = authenticator ?? new SoftAuthenticator(() => ORIGIN)
  }

  async fetch(url: string, init: RequestInit & { crossSite?: boolean } = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.cookies.size > 0) {
      headers.set('Cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '))
    }
    if (!init.crossSite) headers.set('Sec-Fetch-Site', 'same-origin')
    const res = await fetch(new URL(url, ORIGIN), { ...init, headers, redirect: 'manual' })
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(';')
      const index = pair!.indexOf('=')
      const name = pair!.slice(0, index)
      const value = pair!.slice(index + 1)
      if (/Max-Age=0/.test(cookie) || !value) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    return res
  }

  async post(path: string, body: unknown, init: { crossSite?: boolean } = {}): Promise<Response> {
    return this.fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...init,
    })
  }

  /** The JSON a test page renders in <pre id="data">. */
  async page(url: string): Promise<any> {
    const res = await this.fetch(url)
    assert.equal(res.status, 200, `${url} → ${res.status}`)
    const html = await res.text()
    const match = /<pre id="data">([\s\S]*?)<\/pre>/.exec(html)
    assert.ok(match, 'the page renders its data')
    return JSON.parse(
      match[1]!
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#39;/g, "'"),
    )
  }

  async join(token: string, extra: Record<string, unknown> = {}) {
    const options = await this.post('/_teams/passkey/join/options', { token, ...extra })
    assert.equal(options.status, 200, await options.clone().text())
    const response = this.authenticator.create(await options.json())
    const verify = await this.post('/_teams/passkey/join/verify', {
      token,
      response,
      timeZone: this.timeZone,
    })
    assert.equal(verify.status, 200, await verify.clone().text())
    return (await verify.json()) as { status: string; code?: string }
  }

  async joinStatus(token: string): Promise<string> {
    const res = await this.fetch(`/_teams/join/status?token=${encodeURIComponent(token)}`)
    return ((await res.json()) as { status: string }).status
  }

  /** Sign in with a passkey: this browser's, or another person's on a shared computer. */
  async signIn(request?: string, authenticator = this.authenticator): Promise<string | null> {
    const options = await this.post('/_teams/passkey/login/options', { request })
    assert.equal(options.status, 200)
    const response = authenticator.get(await options.json())
    const verify = await this.post('/_teams/passkey/login/verify', {
      request,
      response,
      timeZone: this.timeZone,
    })
    assert.equal(verify.status, 200, await verify.clone().text())
    return ((await verify.json()) as { redirect: string | null }).redirect
  }
}

/** An MCP client doing OAuth with PKCE, like Claude Code. */
class Agent {
  clientId = ''
  readonly redirectUri = 'http://127.0.0.1:43123/callback'
  verifier = randomBytes(32).toString('base64url')
  state = randomBytes(8).toString('base64url')

  async register(): Promise<void> {
    const res = await fetch(`${ORIGIN}/_teams/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test Agent',
        redirect_uris: ['http://127.0.0.1/callback'],
        token_endpoint_auth_method: 'none',
      }),
    })
    assert.equal(res.status, 201, await res.clone().text())
    this.clientId = ((await res.json()) as { client_id: string }).client_id
  }

  authorizeUrl(resource: string, extra: Record<string, string> = {}): string {
    const challenge = createHash('sha256').update(this.verifier).digest('base64url')
    return (
      '/_teams/authorize?' +
      new URLSearchParams({
        response_type: 'code',
        client_id: this.clientId,
        redirect_uri: this.redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: this.state,
        resource,
        ...extra,
      })
    )
  }

  async token(params: Record<string, string>): Promise<{ status: number; body: any }> {
    const res = await fetch(`${ORIGIN}/_teams/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, ...params }),
    })
    return { status: res.status, body: await res.json() }
  }

  async exchange(callback: string): Promise<{ status: number; body: any }> {
    const url = new URL(callback)
    assert.equal(url.origin + url.pathname, this.redirectUri.replace('43123', url.port))
    assert.equal(url.searchParams.get('state'), this.state)
    assert.equal(url.searchParams.get('iss'), ORIGIN)
    return this.token({
      grant_type: 'authorization_code',
      code: url.searchParams.get('code')!,
      code_verifier: this.verifier,
      redirect_uri: this.redirectUri,
    })
  }
}

/** The whole dance: authorize in the browser, consent, exchange the code. */
async function connect(browser: Browser, agent: Agent, path = '/pedidos') {
  const res = await browser.fetch(agent.authorizeUrl(`${ORIGIN}${path}`))
  assert.equal(res.status, 302)
  let location = res.headers.get('location')!
  if (location.includes('/team/consent')) {
    const request = new URL(location).searchParams.get('request')!
    const approve = await browser.fetch('/team/_action/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request }),
    })
    assert.equal(approve.status, 303, await approve.clone().text())
    location = approve.headers.get('location')!
  }
  assert.ok(location.startsWith('http://127.0.0.1:43123/callback'), location)
  const tokens = await agent.exchange(location)
  assert.equal(tokens.status, 200, JSON.stringify(tokens.body))
  return tokens.body as { access_token: string; refresh_token: string; scope: string }
}

function mcp(token: string, path = '/pedidos'): McpTestClient {
  return new McpTestClient(
    () => ORIGIN,
    path,
    { Authorization: `Bearer ${token}` },
    {
      name: 'test-agent',
      version: '1.0.0',
    },
    {},
  )
}

const acceptAll = () => ({ action: 'accept' as const, content: {} })

before(async () => {
  const httpServerProvider = new HttpServerProvider()
  const expressProvider = new ExpressProvider(httpServerProvider)
  expressProvider.getExpress()
  server = httpServerProvider.getHttpServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  ORIGIN = `http://127.0.0.1:${(server.address() as { port: number }).port}`

  scope = container.createChildContainer()
  scope.register(Container, { useValue: scope })
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  scope.registerInstance(
    McpTeamConfig,
    Object.assign(Object.create(McpTeamConfig.prototype), {
      url: ORIGIN,
      signingKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    }),
  )
  scope.registerInstance(ClientMetadataFetcher, fetcher)
  scope.resolve(UiRendererRegistry).setDefault(new PreactRenderer())
  registerUiControllers([TestTeamPages, TestAppPages], { baseContainer: scope, expressProvider })
  registerMcpServers([OrdersServer, BillingServer], { baseContainer: scope, expressProvider })
})

after(() => new Promise<void>((resolve) => server.close(() => resolve())))

describe('MCP Teams flows', () => {
  const owner = new Browser()
  const ownerAgent = new Agent()
  let ownerToken = ''
  const ana = new Browser()
  const anaAgent = new Agent()
  const stranger = new Browser()
  let anaToken = ''
  let anaRefresh = ''
  let anaCode = ''
  let strangerCode = ''
  let invitationToken = ''

  test('the owner link makes its user the owner', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50)) // the startup owner link, first
    const link = await scope.resolve(TeamInvitations).ownerLink()
    assert.ok(link?.startsWith(`${ORIGIN}/team/join?token=`))
    const token = new URL(link!).searchParams.get('token')!
    const page = await owner.page(link!)
    assert.equal(page.kind, 'owner')
    assert.equal(page.status, 'open')
    assert.deepEqual(page.sources, ['passkey'])

    const refused = await owner.post('/_teams/passkey/join/options', { token })
    assert.equal(refused.status, 400, 'the owner link asks for an email')
    const joined = await owner.join(token, { email: 'Olga@Acme.test', name: 'Olga' })
    assert.deepEqual(joined, { status: 'confirmed' })
    assert.equal((await owner.page(link!)).status, 'used')
    assert.equal(await scope.resolve(TeamInvitations).ownerLink(), undefined, 'no more owner links')
  })

  test('the owner connects an agent: consent once, then a token for that server', async () => {
    await ownerAgent.register()
    const res = await owner.fetch(ownerAgent.authorizeUrl(`${ORIGIN}/pedidos`))
    const consent = res.headers.get('location')!
    assert.ok(consent.startsWith(`${ORIGIN}/team/consent?request=`), consent)
    const info = await owner.page(consent)
    assert.equal(info.client.name, 'Test Agent')
    assert.equal(info.client.redirectHost, '127.0.0.1:43123')
    assert.equal(info.server.name, 'pedidos')
    assert.equal(info.teammate.email, 'olga@acme.test')
    assert.equal(info.teammate.teamRole, 'owner')

    const tokens = await connect(owner, ownerAgent)
    ownerToken = tokens.access_token
    const names = (await mcp(ownerToken).listTools()).map((t) => t.name)
    for (const name of [
      'listOrders',
      'cancelOrder',
      'inviteTeammate',
      'confirmTeammate',
      'setRole',
    ]) {
      assert.ok(names.includes(name), `${name} is listed for the owner`)
    }
  })

  test('the owner invites Ana from the agent; the link opens a join page for her', async () => {
    const result = await mcp(ownerToken).callTool('inviteTeammate', {
      email: 'ana@acme.test',
      name: 'Ana',
      role: 'lector',
    })
    assert.ok(!result.isError, JSON.stringify(result))
    const text = (result.content[0] as { text: string }).text
    const link = /(http\S+\/team\/join\?token=\S+)/.exec(text)?.[1]
    assert.ok(link, text)
    invitationToken = new URL(link!).searchParams.get('token')!
    const page = await ana.page(link!)
    assert.equal(page.kind, 'member')
    assert.equal(page.email, 'ana@acme.test')
    assert.deepEqual(page.roles, [{ server: 'pedidos', role: 'lector' }])
  })

  test('registering with a passkey leaves Ana pending, with a code for the admin', async () => {
    const joined = await ana.join(invitationToken)
    assert.equal(joined.status, 'pending')
    assert.match(joined.code!, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/)
    anaCode = joined.code!
    assert.equal(await ana.joinStatus(invitationToken), 'pending')
    const page = await ana.page(`/team/join?token=${invitationToken}`)
    assert.deepEqual(
      page.joinRequest,
      { status: 'pending', code: anaCode },
      'shown again on reload',
    )

    // Someone else with the leaked link registers too: it does not burn the invitation.
    const other = await stranger.join(invitationToken)
    assert.equal(other.status, 'pending')
    strangerCode = other.code!
  })

  test('the admin confirms the code Ana gives them; her page signs her in', async () => {
    const admin = mcp(ownerToken).withElicitation(acceptAll)
    const result = await admin.callTool('confirmTeammate', { code: anaCode.toLowerCase() })
    assert.ok(!result.isError, JSON.stringify(result))
    assert.match(
      admin.asked[0]!.request.params.message,
      /registered (from .+ )?just now is Ana <ana@acme.test>\? They will join as lector on pedidos\./,
    )
    // Clients name the buttons ("Enviar" on claude.ai): the message says what they do.
    assert.match(
      admin.asked[0]!.request.params.message,
      /Submit to confirm, or decline to change nothing\.$/,
    )
    assert.equal(await ana.joinStatus(invitationToken), 'confirmed')
    assert.equal(await stranger.joinStatus(invitationToken), 'rejected')
    const joined = await scope.resolve(McpTeamDirectory).byEmail('ana@acme.test')
    assert.equal(
      joined?.timeZone,
      'America/Bogota',
      'her browser’s time zone, kept until confirmed',
    )

    const late = await admin.callTool('confirmTeammate', { code: strangerCode })
    assert.equal(late.isError, true, 'the invitation is used: the stranger cannot be confirmed')

    const options = await ana.page('/team/connect')
    assert.equal(options.length, 1)
    assert.equal(options[0].server, 'pedidos')
    assert.equal(options[0].role, 'lector')
    assert.equal(options[0].claudeCode, `claude mcp add --transport http pedidos ${ORIGIN}/pedidos`)
  })

  test('Ana connects her agent: she sees only what her role allows', async () => {
    await anaAgent.register()
    const tokens = await connect(ana, anaAgent)
    anaToken = tokens.access_token
    anaRefresh = tokens.refresh_token
    assert.equal(tokens.scope, 'read')
    const names = (await mcp(anaToken).listTools()).map((t) => t.name)
    assert.deepEqual(names, ['listOrders'])
    const result = await mcp(anaToken).callTool('listOrders')
    assert.equal((result.content[0] as { text: string }).text, 'orders for ana@acme.test')
  })

  test('the consent is remembered: the next authorization goes straight back with a code', async () => {
    const res = await ana.fetch(anaAgent.authorizeUrl(`${ORIGIN}/pedidos`))
    const location = res.headers.get('location')!
    assert.ok(location.startsWith('http://127.0.0.1:43123/callback?code='), location)
    const replayCheck = new URL(location).searchParams.get('code')!
    const first = await anaAgent.exchange(location)
    assert.equal(first.status, 200)
    const replay = await anaAgent.token({
      grant_type: 'authorization_code',
      code: replayCheck,
      code_verifier: anaAgent.verifier,
    })
    assert.equal(replay.status, 400)
    assert.equal(replay.body.error, 'invalid_grant')
    const refreshed = await anaAgent.token({
      grant_type: 'refresh_token',
      refresh_token: first.body.refresh_token,
    })
    assert.equal(refreshed.status, 400, 'a replayed code revokes the tokens it produced')
  })

  test('refresh tokens rotate, and reusing an old one revokes the family', async () => {
    const first = await anaAgent.token({ grant_type: 'refresh_token', refresh_token: anaRefresh })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.notEqual(first.body.refresh_token, anaRefresh)
    const reuse = await anaAgent.token({ grant_type: 'refresh_token', refresh_token: anaRefresh })
    assert.equal(reuse.body.error, 'invalid_grant')
    const after = await anaAgent.token({
      grant_type: 'refresh_token',
      refresh_token: first.body.refresh_token,
    })
    assert.equal(after.body.error, 'invalid_grant', 'the whole family is revoked')
    const repo = scope.resolve(TeamRefreshTokenRepository)
    assert.ok(
      (await repo.findOneByTokenHash(
        createHash('sha256').update(first.body.refresh_token).digest('base64url'),
      ))!.status === 'revoked',
    )
  })

  test('a wrong PKCE verifier or another client cannot redeem a code', async () => {
    const res = await ana.fetch(anaAgent.authorizeUrl(`${ORIGIN}/pedidos`))
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!
    const wrong = await anaAgent.token({
      grant_type: 'authorization_code',
      code,
      code_verifier: randomBytes(32).toString('base64url'),
    })
    assert.equal(wrong.body.error, 'invalid_grant')
    assert.match(wrong.body.error_description, /code_verifier/)
    const otherClient = await ownerAgent.token({
      grant_type: 'authorization_code',
      code,
      code_verifier: anaAgent.verifier,
    })
    assert.equal(otherClient.body.error, 'invalid_grant')
  })

  test('signing in with the passkey on a new browser goes through the login page', async () => {
    const laptop = new Browser(ana.authenticator)
    const agent = new Agent()
    await agent.register()
    const res = await laptop.fetch(agent.authorizeUrl(`${ORIGIN}/pedidos`))
    const login = res.headers.get('location')!
    assert.ok(login.startsWith(`${ORIGIN}/team/login?request=`), login)
    const request = new URL(login).searchParams.get('request')!
    const info = await laptop.page(login)
    assert.deepEqual(info.sources, ['passkey'])
    assert.equal(info.client.name, 'Test Agent')
    const next = await laptop.signIn(request)
    assert.ok(next?.startsWith(`${ORIGIN}/team/consent?request=${request}`), String(next))
  })

  test('an app page signs a teammate in by itself: signInWithPasskey() with no request', async () => {
    const browser = new Browser(ana.authenticator)
    browser.timeZone = 'Europe/Madrid' // she is travelling
    assert.equal(await browser.page('/app/me'), null, 'nobody is signed in on this browser yet')
    assert.equal(await browser.signIn(), null, 'no request: nowhere to go, the page reloads itself')
    assert.equal((await browser.page('/app/me')).email, 'ana@acme.test')
    const directory = scope.resolve(McpTeamDirectory)
    assert.equal(
      (await directory.byEmail('ana@acme.test'))?.timeZone,
      'Europe/Madrid',
      'each sign-in brings the time zone of the browser she uses now',
    )
    browser.timeZone = 'Not/AZone'
    await browser.signIn()
    assert.equal((await directory.byEmail('ana@acme.test'))?.timeZone, 'Europe/Madrid')

    // SensitivePageGuard on the app's page: the team pages' headers, actions only from the same site.
    const page = await browser.fetch('/app/me')
    assert.equal(page.headers.get('cache-control'), 'no-store')
    assert.equal(
      page.headers.get('content-security-policy'),
      "frame-ancestors 'none'; base-uri 'none'",
    )
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
    const saved = await browser.post('/app/_action/save', {})
    assert.equal(saved.status, 200)
    assert.deepEqual(await saved.json(), { savedBy: 'ana@acme.test' })
    const crossSite = await browser.post('/app/_action/save', {}, { crossSite: true })
    assert.equal(crossSite.status, 403)
  })

  test('“use another account” on the consent page signs out and keeps the request', async () => {
    const shared = new Browser(ana.authenticator)
    await shared.signIn()
    const agent = new Agent()
    await agent.register()
    const res = await shared.fetch(agent.authorizeUrl(`${ORIGIN}/pedidos`))
    const consent = res.headers.get('location')!
    assert.ok(consent.includes('/team/consent?request='), consent)
    assert.equal((await shared.page(consent)).teammate.email, 'ana@acme.test')
    const request = new URL(consent).searchParams.get('request')!
    const form = { 'Content-Type': 'application/x-www-form-urlencoded' }

    const fromElsewhere = await owner.fetch('/team/_action/switchAccount', {
      method: 'POST',
      headers: form,
      body: new URLSearchParams({ request }),
    })
    assert.equal(fromElsewhere.status, 403, 'only the browser that started the request')

    const switched = await shared.fetch('/team/_action/switchAccount', {
      method: 'POST',
      headers: form,
      body: new URLSearchParams({ request }),
    })
    assert.equal(switched.status, 303, await switched.clone().text())
    assert.equal(switched.headers.get('location'), `${ORIGIN}/team/login?request=${request}`)
    assert.equal((await shared.fetch(consent)).status, 401, 'nobody is signed in now')

    const next = await shared.signIn(request, owner.authenticator)
    assert.ok(next?.startsWith(`${ORIGIN}/team/consent?request=${request}`), String(next))
    assert.equal((await shared.page(next!)).teammate.email, 'olga@acme.test')
  })

  test('a member without a role on a server ends on the error page', async () => {
    const res = await ana.fetch(anaAgent.authorizeUrl(`${ORIGIN}/facturacion`))
    const location = res.headers.get('location')!
    assert.equal(location, `${ORIGIN}/team/error?error=no_access`)
    const page = await ana.page(location)
    assert.equal(page.code, 'no_access')
  })

  test('a request started in one browser cannot be approved from another', async () => {
    const agent = new Agent()
    await agent.register()
    const res = await ana.fetch(agent.authorizeUrl(`${ORIGIN}/pedidos`))
    const location = res.headers.get('location')!
    assert.ok(location.includes('/team/consent?request='), location)
    const request = new URL(location).searchParams.get('request')!
    const approve = await owner.fetch('/team/_action/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request }),
    })
    assert.equal(approve.status, 403)
  })

  test('cross-site posts to the team pages and the passkey endpoints are refused', async () => {
    const res = await ana.post('/_teams/passkey/login/options', {}, { crossSite: true })
    assert.equal(res.status, 403)
    const approve = await ana.fetch('/team/_action/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://evil.test' },
      body: new URLSearchParams({ request: 'x' }),
      crossSite: true,
    })
    assert.equal(approve.status, 403)
    const page = await ana.fetch('/team/error?error=no_access')
    assert.equal(
      page.headers.get('content-security-policy'),
      "frame-ancestors 'none'; base-uri 'none'",
    )
    assert.equal(page.headers.get('cache-control'), 'no-store')
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  })

  test('a redirect URI the client did not register never gets a redirect', async () => {
    const res = await ana.fetch(
      anaAgent
        .authorizeUrl(`${ORIGIN}/pedidos`)
        .replace(
          encodeURIComponent(anaAgent.redirectUri),
          encodeURIComponent('https://evil.test/callback'),
        ),
    )
    assert.equal(res.headers.get('location'), `${ORIGIN}/team/error?error=invalid_redirect_uri`)
  })

  test('a client identified by its metadata document URL needs no registration', async () => {
    const clientId = 'https://agent.example.test/oauth/client.json'
    fetcher.documents.set(clientId, {
      client_id: clientId,
      client_name: 'Metadata Agent',
      redirect_uris: ['https://agent.example.test/callback'],
      // Like claude.ai's: it lists a grant this server does not support, and that is fine.
      grant_types: [
        'authorization_code',
        'refresh_token',
        'urn:ietf:params:oauth:grant-type:jwt-bearer',
      ],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    })
    const agent = new Agent()
    agent.clientId = clientId
    const url = agent
      .authorizeUrl(`${ORIGIN}/pedidos`)
      .replace(
        encodeURIComponent(agent.redirectUri),
        encodeURIComponent('https://agent.example.test/callback'),
      )
    const res = await ana.fetch(url)
    const consent = res.headers.get('location')!
    assert.ok(consent.includes('/team/consent?request='), consent)
    assert.equal((await ana.page(consent)).client.name, 'Metadata Agent')

    fetcher.documents.set('https://agent.example.test/liar.json', {
      client_id: 'https://someone-else.test/client.json',
      redirect_uris: ['https://agent.example.test/callback'],
    })
    agent.clientId = 'https://agent.example.test/liar.json'
    const liar = await ana.fetch(
      agent
        .authorizeUrl(`${ORIGIN}/pedidos`)
        .replace(
          encodeURIComponent(agent.redirectUri),
          encodeURIComponent('https://agent.example.test/callback'),
        ),
    )
    assert.equal(liar.headers.get('location'), `${ORIGIN}/team/error?error=invalid_client`)
  })

  test('PKCE S256 and a known resource are required', async () => {
    const noPkce = await ana.fetch(
      anaAgent.authorizeUrl(`${ORIGIN}/pedidos`, { code_challenge_method: 'plain' }),
    )
    const error = new URL(noPkce.headers.get('location')!)
    assert.equal(error.searchParams.get('error'), 'invalid_request')
    assert.equal(error.searchParams.get('state'), anaAgent.state)
    assert.equal(error.searchParams.get('iss'), ORIGIN)
    const unknown = await ana.fetch(anaAgent.authorizeUrl('https://elsewhere.test/mcp'))
    assert.equal(
      new URL(unknown.headers.get('location')!).searchParams.get('error'),
      'invalid_target',
    )
  })

  test('DCR accepts only public clients with https or loopback redirects', async () => {
    const register = (body: unknown) =>
      fetch(`${ORIGIN}/_teams/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    const secret = await register({
      redirect_uris: ['https://a.test/cb'],
      token_endpoint_auth_method: 'client_secret_post',
    })
    assert.equal(secret.status, 400)
    const http = await register({ redirect_uris: ['http://a.test/cb'] })
    assert.equal(((await http.json()) as { error: string }).error, 'invalid_redirect_uri')

    const noCodeFlow = await register({
      redirect_uris: ['https://a.test/cb'],
      grant_types: ['client_credentials'],
    })
    assert.equal(noCodeFlow.status, 400)
    // Grants this server does not support are left out of the registration, not refused.
    const extra = await register({
      redirect_uris: ['https://a.test/cb'],
      grant_types: ['authorization_code', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
    })
    assert.equal(extra.status, 201)
    assert.deepEqual(((await extra.json()) as { grant_types: string[] }).grant_types, [
      'authorization_code',
      'refresh_token',
    ])
  })

  test('with MCP_TEAMS_LANGUAGE=es, the forms and errors people read are in Spanish', async () => {
    const config = scope.resolve(McpTeamConfig)
    config.language = 'es'
    try {
      const admin = mcp(ownerToken).withElicitation(() => ({ action: 'decline' as const }))
      const result = await admin.callTool('setRole', { email: 'ana@acme.test', role: 'editor' })
      assert.ok(!result.isError, JSON.stringify(result))
      assert.equal(
        admin.asked[0]!.request.params.message,
        '¿Dar a ana@acme.test el rol editor en pedidos (ahora: lector)? ' +
          'Envía para confirmar, o rechaza para no cambiar nada.',
      )

      // What the islands get from the passkey endpoints: the code and its message.
      const expired = await owner.post('/_teams/passkey/login/verify', { response: {} })
      assert.equal(expired.status, 400)
      assert.deepEqual(await expired.json(), {
        error: {
          code: 'sign_in_expired',
          message: 'El inicio de sesión venció. Inténtalo de nuevo.',
        },
      })

      assert.equal(
        (await owner.page('/team/error?error=no_access')).message,
        'No tienes acceso a este servidor. Pídele un rol a un admin de tu equipo.',
      )
      // A refusal thrown while rendering a page, too.
      const join = await owner.fetch('/team/join?token=nope')
      assert.equal(join.status, 404)
      assert.match(await join.text(), /Este enlace de invitación no es válido\./)
    } finally {
      config.language = 'en'
    }
  })

  test('the admin changes Ana’s role: it applies on her next call, with the same token', async () => {
    // Her agent listens for changes to its tool list; so does the owner's.
    const anaStream = await mcp(anaToken).listen({ toolsListChanged: true })
    assert.deepEqual(anaStream.acknowledged, { toolsListChanged: true })
    const ownerStream = await mcp(ownerToken).listen({ toolsListChanged: true })

    const admin = mcp(ownerToken).withElicitation(acceptAll)
    const result = await admin.callTool('setRole', { email: 'ana@acme.test', role: 'editor' })
    assert.ok(!result.isError, JSON.stringify(result))

    await anaStream.next('notifications/tools/list_changed')
    assert.equal(ownerStream.notifications.length, 0, 'only the member whose role changed')
    const names = (await mcp(anaToken).listTools()).map((t) => t.name)
    assert.deepEqual(names.sort(), ['cancelOrder', 'listOrders'])
    await anaStream.close()
    await ownerStream.close()
  })

  test('without forms in the client, a change is not made and the tool says so', async () => {
    const result = await mcp(ownerToken).callTool('removeTeammate', { email: 'ana@acme.test' })
    assert.match(
      (result.content[0] as { text: string }).text,
      /^Not done: this action needs a confirmation form/,
    )
    assert.equal((await mcp(anaToken).listTools()).length, 2)
  })

  test('a member cannot use the administration tools', async () => {
    await assert.rejects(mcp(anaToken).callTool('listTeammates'), /lacks team:manage/)
  })

  test('removing Ana cuts her agents off on the next request', async () => {
    const admin = mcp(ownerToken).withElicitation(acceptAll)
    const listed = await admin.callTool('listTeammates')
    const members =
      (listed.structuredContent as any)?.members ??
      JSON.parse((listed.content[0] as any).text).members
    assert.deepEqual(
      members.map((m: any) => [m.email, m.teamRole ?? null, m.roles]),
      [
        ['olga@acme.test', 'owner', {}],
        ['ana@acme.test', null, { pedidos: 'editor' }],
      ],
    )
    // The app's own code sees the same team through McpTeamDirectory.
    const directory = scope.resolve(McpTeamDirectory)
    const anaPerson = await directory.byEmail(' ANA@acme.test ')
    assert.deepEqual(anaPerson && { ...anaPerson, id: undefined }, {
      id: undefined,
      email: 'ana@acme.test',
      name: 'Ana',
      roles: { pedidos: 'editor' },
      timeZone: 'America/Bogota', // she signed in again from a browser in Bogotá
    })
    assert.deepEqual(await directory.byId(anaPerson!.id), anaPerson)
    assert.deepEqual(
      (await directory.list()).map((p) => [p.email, p.teamRole ?? null]),
      [
        ['olga@acme.test', 'owner'],
        ['ana@acme.test', null],
      ],
    )

    const removed = await admin.callTool('removeTeammate', { email: 'ana@acme.test' })
    assert.ok(!removed.isError, JSON.stringify(removed))
    assert.equal(await directory.byEmail('ana@acme.test'), undefined, 'only active members')
    assert.equal(await directory.byId(anaPerson!.id), undefined)
    assert.deepEqual(
      (await directory.list()).map((p) => p.email),
      ['olga@acme.test'],
    )
    const res = await mcp(anaToken).request('tools/list')
    assert.equal(res.status, 401)
    assert.match(res.headers.get('www-authenticate')!, /Not a member of this team/)
    const stillSignedIn = await ana.fetch(anaAgent.authorizeUrl(`${ORIGIN}/pedidos`))
    assert.equal(
      stillSignedIn.headers.get('location'),
      `${ORIGIN}/team/error?error=not_a_member`,
      'her browser is still signed in, but she is no longer on the team',
    )
  })

  test('the owner cannot be removed and only the owner names admins', async () => {
    const admin = mcp(ownerToken).withElicitation(acceptAll)
    const self = await admin.callTool('removeTeammate', { email: 'olga@acme.test' })
    assert.equal(self.isError, true)
    assert.match((self.content[0] as { text: string }).text, /transfer ownership first/)
  })
})
