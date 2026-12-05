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
  /**
   * Permissions the app checks itself with `teammate.can()`, rather than a
   * tool's `@mcpScopes` (a rule about data such as "sees every record", or a
   * generic tool that reads its permission from configuration), with what
   * each one allows. Roles grant them like any other permission; the owner
   * has them all. Tool scopes may be described here too. `listRoles` shows
   * the descriptions to the admin.
   */
  permissions?: Record<string, string>
}
