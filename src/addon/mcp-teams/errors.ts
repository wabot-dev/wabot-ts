import { CustomError } from '@/core/error'
import { type IMcpTeamMessages, MCP_TEAM_MESSAGES } from './messages'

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
 * Why something a person did on a team page failed. The error page gets only
 * the code (never free text from the request, which could be used for
 * phishing) and shows its own message, or `McpTeam.describeError`'s; the
 * passkey endpoints answer the code with the message in the team's language.
 */
export type McpTeamErrorCode =
  // the error page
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
  // the islands (passkey endpoints) and the pages' actions
  | 'invitation_no_passkey'
  | 'cross_site'
  | 'sign_in_expired'
  | 'passkey_unknown'
  | 'passkey_failed'
  | 'passkey_registered'
  | 'registration_expired'
  | 'email_required'
  | 'too_many_registrations'
  | 'too_many_attempts'
  | 'unexpected'

/** A refusal shown to a person on a team page: an HTTP status and a code for the page. */
export class McpTeamError extends CustomError {
  declare code: McpTeamErrorCode

  /** `messages`: the team's (`McpTeamConfig.messages`) where it is at hand; English otherwise. */
  constructor(
    code: McpTeamErrorCode,
    httpCode = 400,
    messages: IMcpTeamMessages = MCP_TEAM_MESSAGES.en,
  ) {
    super({ httpCode, message: messages.errors[code], code })
    this.name = 'McpTeamError'
  }

  /** The same error in the team's language. */
  localized(messages: IMcpTeamMessages): this {
    this.message = messages.errors[this.code] ?? this.message
    return this
  }
}
