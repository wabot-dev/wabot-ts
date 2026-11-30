import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Env } from '@/core/env'
import { singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import {
  type IMcpTeamMessages,
  MCP_TEAM_LANGUAGES,
  MCP_TEAM_MESSAGES,
  type McpTeamLanguage,
} from './messages'

const logger = new Logger('wabot:mcp-teams')

const KEYGEN_HINT =
  'Generate one with `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256` and set ' +
  'the PEM (newlines or \\n) in MCP_TEAMS_SIGNING_KEY.'

function isLocalhost(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
}

/**
 * Normalize `MCP_TEAMS_URL`: the app's public origin, which is the issuer of
 * every token. https (or a localhost URL), no path, query or fragment.
 */
export function parseTeamUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`MCP_TEAMS_URL must be a URL like https://mcp.example.com (got '${value}')`)
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost(url))) {
    throw new Error(`MCP_TEAMS_URL must be https outside localhost (got '${value}')`)
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error(
      `MCP_TEAMS_URL is the app's origin, without path, query or fragment (got '${value}')`,
    )
  }
  return url.origin
}

/**
 * The development signing key: generated once in `dir` and reused, so tokens
 * survive restarts. Never used in production.
 */
export function developmentSigningKey(dir: string): string {
  const file = join(dir, 'signing-key.pem')
  if (existsSync(file)) return readFileSync(file, 'utf8')
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, pem, { mode: 0o600 })
  chmodSync(file, 0o600)
  logger.info(`MCP Teams: generated a development signing key in ${file}`)
  return pem
}

/**
 * MCP Teams settings read from the environment. Resolved only when a server
 * uses `@mcpTeam`. Register your own instance to configure it in code (tests
 * do).
 *
 * - `MCP_TEAMS_URL`: the app's public origin, the issuer of every token.
 *   Defaults to `http://localhost:<PORT>` outside production.
 * - `MCP_TEAMS_SIGNING_KEY`: P-256 private key (PEM) that signs the access
 *   tokens. Outside production, one is generated in `.wabot/mcp-teams/`.
 * - `MCP_TEAMS_LANGUAGE`: `en` (default) or `es`, the language of what the
 *   framework writes for people: confirmation forms and error messages.
 */
@singleton()
export class McpTeamConfig {
  url: string
  signingKey: string
  language: McpTeamLanguage = 'en'

  /** The built-in texts in the team's language. */
  get messages(): IMcpTeamMessages {
    return MCP_TEAM_MESSAGES[this.language] ?? MCP_TEAM_MESSAGES.en
  }

  constructor(env: Env) {
    const production = env.requireString('NODE_ENV', { default: '' }) === 'production'

    const url = env.requireString('MCP_TEAMS_URL', { default: '' })
    if (url) {
      this.url = parseTeamUrl(url)
    } else if (production) {
      throw new Error(
        "MCP Teams: set MCP_TEAMS_URL to the app's public origin (https://…). It is the issuer " +
          'of every token: choose the final domain before inviting anyone.',
      )
    } else {
      this.url = `http://localhost:${env.requireString('PORT', { default: '3000' })}`
    }

    const language = env.requireString('MCP_TEAMS_LANGUAGE', { default: 'en' }).trim()
    if (!(MCP_TEAM_LANGUAGES as readonly string[]).includes(language)) {
      throw new Error(
        `MCP Teams: MCP_TEAMS_LANGUAGE must be one of ${MCP_TEAM_LANGUAGES.join(', ')} ` +
          `(got '${language}')`,
      )
    }
    this.language = language as McpTeamLanguage

    const key = env.requireString('MCP_TEAMS_SIGNING_KEY', { default: '' })
    if (key) {
      this.signingKey = key.replace(/\\n/g, '\n')
    } else if (production) {
      throw new Error(`MCP Teams: MCP_TEAMS_SIGNING_KEY is required in production. ${KEYGEN_HINT}`)
    } else {
      this.signingKey = developmentSigningKey(join(process.cwd(), '.wabot', 'mcp-teams'))
    }
  }
}
