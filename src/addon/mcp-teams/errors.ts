import { CustomError } from '@/core/error'

/** An OAuth error answered by the token, registration and revocation endpoints (RFC 6749 §5.2). */
export class TeamOAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description)
    this.name = 'TeamOAuthError'
  }
}

/**
 * Why the person ends on the `error` page. The page gets only the code (never
 * free text from the request, which could be used for phishing) and shows its
 * own message; `McpTeam.describeError` has a default one.
 */
export type McpTeamErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_redirect_uri'
  | 'request_expired'
  | 'no_access'
  | 'not_a_member'
  | 'invitation_invalid'
  | 'invitation_expired'
  | 'invitation_revoked'
  | 'invitation_used'
  | 'session_required'

export const MCP_TEAM_ERROR_MESSAGES: Record<McpTeamErrorCode, string> = {
  invalid_request: 'The request is not valid. Start again from your agent.',
  invalid_client: 'The app asking for access is not registered or could not be verified.',
  invalid_redirect_uri: 'The app asked to return to an address it did not register.',
  request_expired: 'This request expired. Start again from your agent.',
  no_access: 'You do not have access to this server. Ask an admin of your team for a role.',
  not_a_member: 'You are not a member of this team. Ask an admin to invite you.',
  invitation_invalid: 'This invitation link is not valid.',
  invitation_expired: 'This invitation expired. Ask an admin for a new one.',
  invitation_revoked: 'This invitation was revoked.',
  invitation_used: 'This invitation was already used.',
  session_required: 'Sign in first.',
}

/** A refusal shown to a person on a team page: an HTTP status and a code for the page. */
export class McpTeamError extends CustomError {
  declare code: McpTeamErrorCode

  constructor(code: McpTeamErrorCode, httpCode = 400, message = MCP_TEAM_ERROR_MESSAGES[code]) {
    super({ httpCode, message, code })
    this.name = 'McpTeamError'
  }
}
