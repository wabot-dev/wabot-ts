import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { container, injectable } from '@/core/injection'
import { type IMiddleware } from '@/feature/rest-controller'
import { UiControllerMetadataStore, uiController, view } from '@/feature/ui-controller'
import { isPrivateAddress } from './oauth/ClientMetadataFetcher'
import { isClientMetadataUrl } from './oauth/TeamClients'
import { McpTeamPageStore } from './pages/McpTeamPageStore'
import { isAllowedRedirectUri, matchesRedirectUri, timeZoneOf } from './util'
import { normalizeCode } from './invitations/TeamInvitations'

describe('MCP Teams pieces', () => {
  test('a time zone from the browser is kept only if it is a real IANA zone', () => {
    assert.equal(timeZoneOf('America/Bogota'), 'America/Bogota')
    assert.equal(timeZoneOf('america/bogota'), 'America/Bogota', 'in its canonical spelling')
    assert.equal(timeZoneOf('UTC'), 'UTC')
    for (const value of ['Not/AZone', '', 42, null, undefined, 'x'.repeat(65), '<script>']) {
      assert.equal(timeZoneOf(value), undefined, String(value))
    }
  })

  test('server-side fetches never reach private, loopback or link-local addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
    ]) {
      assert.equal(isPrivateAddress(address), true, address)
    }
    for (const address of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111']) {
      assert.equal(isPrivateAddress(address), false, address)
    }
  })

  test('redirect URIs: https or loopback, and loopback may change its port', () => {
    assert.equal(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback'), true)
    assert.equal(isAllowedRedirectUri('http://localhost:3000/callback'), true)
    assert.equal(isAllowedRedirectUri('http://127.0.0.1/callback'), true)
    assert.equal(isAllowedRedirectUri('http://example.com/callback'), false)
    assert.equal(isAllowedRedirectUri('https://example.com/cb#frag'), false)
    assert.equal(isAllowedRedirectUri('javascript:alert(1)'), false)

    const registered = ['http://127.0.0.1/callback', 'https://app.test/cb']
    assert.equal(matchesRedirectUri(registered, 'http://127.0.0.1:51234/callback'), true)
    assert.equal(matchesRedirectUri(registered, 'http://127.0.0.1:51234/other'), false)
    assert.equal(matchesRedirectUri(registered, 'https://app.test/cb'), true)
    assert.equal(matchesRedirectUri(registered, 'https://app.test:8443/cb'), false)
    assert.equal(matchesRedirectUri(registered, 'http://localhost:51234/callback'), false)
  })

  test('a Client ID Metadata Document URL is https with a path and no dot segments', () => {
    assert.equal(isClientMetadataUrl('https://claude.ai/oauth/mcp-oauth-client-metadata'), true)
    assert.equal(isClientMetadataUrl('https://client.test/'), false)
    assert.equal(isClientMetadataUrl('http://client.test/meta.json'), false)
    assert.equal(isClientMetadataUrl('https://client.test/a/../meta.json'), false)
    assert.equal(isClientMetadataUrl('https://user:pw@client.test/meta.json'), false)
    assert.equal(isClientMetadataUrl('tc_abc'), false)
  })

  test('join codes are read without dashes, spaces or case', () => {
    assert.equal(normalizeCode(' k7p-4qx '), 'K7P4QX')
  })

  test('startup names the team pages that are missing or repeated', () => {
    @uiController('/a')
    class PagesA {
      @view('join')
      join() {}
      @view('login')
      login() {}
    }
    @uiController('/b')
    class PagesB {
      @view('login')
      login() {}
    }
    const store = new McpTeamPageStore()
    store.save({ kind: 'join', controllerConstructor: PagesA, functionName: 'join' })
    store.save({ kind: 'login', controllerConstructor: PagesA, functionName: 'login' })
    store.save({ kind: 'login', controllerConstructor: PagesB, functionName: 'login' })
    assert.throws(
      () => store.routes(container.resolve(UiControllerMetadataStore)),
      (err: Error) => {
        assert.match(err.message, /@mcpTeamPage\('login'\) is on PagesA\.login and PagesB\.login/)
        assert.match(err.message, /no @view is marked @mcpTeamPage\('consent'\)/)
        assert.match(err.message, /no @view is marked @mcpTeamPage\('error'\)/)
        return true
      },
    )
  })
})

describe('UI controller middlewares added by decorators', () => {
  @injectable()
  class Guard implements IMiddleware {
    async handle() {}
  }
  @injectable()
  class Own implements IMiddleware {
    async handle() {}
  }

  test('run on every view and action, before the controller’s own, once', () => {
    const store = new UiControllerMetadataStore()
    class Controller {}
    store.saveControllerMetadata({
      controllerConstructor: Controller,
      path: '/x',
      middlewares: [Own],
    })
    store.saveViewMetadata({
      controllerConstructor: Controller,
      functionName: 'page',
      paramsTypes: [],
    })
    store.saveActionMetadata({
      controllerConstructor: Controller,
      functionName: 'save',
      paramsTypes: [],
    })
    store.addControllerMiddleware(Controller, Guard)
    store.addControllerMiddleware(Controller, Guard)
    const [page] = store.getControllerViewsInfo(Controller)
    const [save] = store.getControllerActionsInfo(Controller)
    assert.deepEqual(page!.controller.middlewares, [Guard, Own])
    assert.deepEqual(save!.controller.middlewares, [Guard, Own])
  })
})
