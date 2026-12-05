import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test, { after, before, describe } from 'node:test'

import { description } from '@/core/description'
import { isString } from '@/core/validation'
import { defineWidget, mcpServer, mcpWidget } from '@/feature/mcp'
import { tools } from '@/feature/tool'
import { createMcpHarness, type McpHarness } from '@/testing'
import { Uploads } from './Uploads'

process.env.WABOT_SECRETS_KEY = randomBytes(32).toString('base64')
process.env.WABOT_PUBLIC_URL = 'https://crm.example.com'

const DropZone = defineWidget(
  function DropZone() {
    return null
  },
  { uploads: true, csp: { resourceDomains: ['https://cdn.test'] } },
)

class ReadArgs {
  @isString()
  @description('Upload id')
  id!: string
}

@tools()
class ImportTools {
  constructor(private uploads: Uploads) {}

  @description('Get a link to upload the list')
  @mcpWidget(DropZone)
  async askForFile() {
    const ticket = await this.uploads.create({ owner: 'ana', purpose: 'import', accept: ['.csv'] })
    return { id: ticket.id, url: ticket.url }
  }

  @description('Read the uploaded list')
  async readFile(args: ReadArgs) {
    const { file, bytes } = await this.uploads.read(args.id, { owner: 'ana', purpose: 'import' })
    return `${file.name}: ${bytes.toString().split('\n').length - 1} rows`
  }
}

@mcpServer({ name: 'crm', tools: [ImportTools] })
class ImportServer {}

describe('uploads from MCP tools', () => {
  let harness: McpHarness
  before(async () => {
    harness = await createMcpHarness({ servers: [ImportServer] })
  })
  after(() => harness.close())

  test('a tool hands out a link, the file goes up, another tool reads it', async () => {
    const asked = await harness.callTool('askForFile', {})
    const ticket = JSON.parse((asked.content[0] as { text: string }).text) as {
      id: string
      url: string
    }
    assert.match(ticket.url, /^https:\/\/crm\.example\.com\/_wabot\/uploads\//)

    const early = await harness.callTool('readFile', { id: ticket.id })
    assert.equal(early.isError, true)

    const sent = await harness.upload(ticket.url, 'nombre\nAna\nLuis\n', { name: 'lista.csv' })
    assert.deepEqual(sent, { status: 200, body: { received: true, name: 'lista.csv', size: 16 } })
    const read = await harness.callTool('readFile', { id: ticket.id })
    assert.equal((read.content[0] as { text: string }).text, 'lista.csv: 3 rows')
  })

  test('a view that uploads may reach the app: its origin joins connectDomains', async () => {
    const resources = await harness.withAppsSupport().listResources()
    const view = resources.find((r) => r.name === 'DropZone')
    assert.deepEqual((view!._meta as any).ui.csp, {
      resourceDomains: ['https://cdn.test'],
      connectDomains: ['https://crm.example.com'],
    })
  })
})
