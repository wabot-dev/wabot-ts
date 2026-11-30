/** A way to sign in to a server: `passkey()`, and later `google()`, `github()`… */
export interface IMcpTeamLoginSource {
  readonly name: string
}

/** Passkeys (WebAuthn). They prove nothing about the person, so an admin confirms each sign-up. */
export function passkey(): IMcpTeamLoginSource {
  return { name: 'passkey' }
}

export interface IMcpTeamOptions {
  /** How people sign in to this server. At least one; each server picks its own. */
  login: IMcpTeamLoginSource[]
  /**
   * The roles of this server: name → permissions, which are the scopes its
   * tools ask for with `@mcpScopes`. Only an admin gives a member a role;
   * a member without one cannot connect to this server.
   */
  roles: Record<string, string[]>
}
