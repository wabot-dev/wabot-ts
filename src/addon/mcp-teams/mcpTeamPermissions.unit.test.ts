import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test, { after, before } from 'node:test'

import { container } from '@/core/injection'
import { Logger, type IErrorMonitor } from '@/core/logger'
import { type IMcpAuthorizationContext } from '@/feature/mcp'
import { type IMcpTeamOptions, McpTeamConfig, passkey } from '.'
import { McpTeamAuthorization } from './McpTeamAuthorization'

// What the app logs at startup about a server's roles and permissions.
const warnings: string[] = []
const monitor: IErrorMonitor = {
  captureError() {},
  captureMessage(message, context) {
    if (context.level === 'warning') warnings.push(message)
  },
}
let previous: IErrorMonitor | null = null

before(() => {
  previous = Logger.getMonitor()
  Logger.setMonitor(monitor)
})

after(() => {
  if (previous) Logger.setMonitor(previous)
})

let servers = 0

/** The warnings a server with these options and these tool scopes logs at startup. */
function startupWarnings(options: Omit<IMcpTeamOptions, 'login'>, scopes: string[]): string[] {
  warnings.length = 0
  const scope = container.createChildContainer()
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  scope.registerInstance(
    McpTeamConfig,
    Object.assign(Object.create(McpTeamConfig.prototype), {
      url: 'https://crm.acme.test',
      signingKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    }),
  )
  const name = `crm${++servers}`
  const context = {
    serverConstructor: class CrmServer {},
    config: { name },
    name,
    path: `/${name}`,
    scopes,
    baseContainer: scope,
  } as unknown as IMcpAuthorizationContext
  new McpTeamAuthorization(context, { login: [passkey()], ...options })
  return [...warnings]
}

test('a permission no tool asks for is a typo, unless the app declares it', () => {
  const roles = { vendedor: ['crm:read'], gerente: ['crm:read', 'crm:all'] }
  const undeclared = startupWarnings({ roles }, ['crm:read'])
  assert.equal(undeclared.length, 1)
  assert.match(undeclared[0]!, /no tool asks for the permission 'crm:all' \(typo\?\)/)
  assert.match(undeclared[0]!, /declare it in permissions/)

  const declared = startupWarnings(
    { roles, permissions: { 'crm:all': 'Sees every record, not only their own' } },
    ['crm:read'],
  )
  assert.deepEqual(declared, [])
})

test('a declared permission no role grants is only the owner’s', () => {
  const found = startupWarnings(
    { roles: { vendedor: ['crm:read'] }, permissions: { 'crm:all': 'Sees every record' } },
    ['crm:read'],
  )
  assert.equal(found.length, 1)
  assert.match(found[0]!, /no role grants the permission 'crm:all', so only the owner has it/)
})

test('describing a tool scope is fine', () => {
  const found = startupWarnings(
    { roles: { vendedor: ['crm:read'] }, permissions: { 'crm:read': 'Reads the CRM' } },
    ['crm:read'],
  )
  assert.deepEqual(found, [])
})
