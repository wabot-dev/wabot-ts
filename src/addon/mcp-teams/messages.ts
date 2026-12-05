import type { McpTeamErrorCode } from './errors'

/** The languages the team's built-in texts come in: `MCP_TEAMS_LANGUAGE`. */
export const MCP_TEAM_LANGUAGES = ['en', 'es'] as const
export type McpTeamLanguage = (typeof MCP_TEAM_LANGUAGES)[number]

export interface IMcpTeamRoleOnServer {
  role: string
  server: string
}

/**
 * What people read that the framework writes, not the app: the confirmation
 * forms the admin tools show in the agent's client, and the messages of the
 * team's errors (the error page's default, and what the passkey endpoints
 * answer to the pages' islands). Tool results and descriptions are for the
 * model and stay in English: it answers in the person's language anyway.
 */
/** The administration tools the framework adds to every `@mcpTeam` server. */
export type McpTeamAdminTool =
  | 'inviteTeammate'
  | 'confirmTeammate'
  | 'listTeammates'
  | 'listInvitations'
  | 'revokeInvitation'
  | 'setRole'
  | 'revokeAccess'
  | 'removeTeammate'
  | 'setTeamRole'
  | 'listRoles'

export interface IMcpTeamMessages {
  errors: Record<McpTeamErrorCode, string>
  /** What people see as each administration tool's name in their agent. */
  titles: Record<McpTeamAdminTool, string>
  confirm: {
    /** Ends every confirmation: clients name the buttons, so it says what they do. */
    hint: string
    teammate(p: {
      who: string
      device?: string
      registeredAt: Date
      roles: IMcpTeamRoleOnServer[]
    }): string
    revokeInvitation(p: { email: string }): string
    setRole(p: { email: string; role: string; server: string; current?: string }): string
    revokeAccess(p: { email: string; server: string }): string
    removeTeammate(p: { email: string }): string
    handOverOwnership(p: { email: string }): string
    makeAdmin(p: { email: string }): string
    removeAdmin(p: { email: string }): string
  }
}

/** "2 minutes ago": a registration is confirmed soon after it, and relative time needs no time zone. */
function ago(date: Date, locale: McpTeamLanguage, justNow: string): string {
  const seconds = Math.round((Date.now() - date.getTime()) / 1000)
  if (seconds < 60) return justNow
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'always' })
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return format.format(-minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (hours < 48) return format.format(-hours, 'hour')
  return format.format(-Math.round(hours / 24), 'day')
}

function list(items: string[], locale: McpTeamLanguage): string {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(items)
}

const en: IMcpTeamMessages = {
  titles: {
    inviteTeammate: 'Invite a teammate',
    confirmTeammate: 'Confirm a teammate',
    listTeammates: 'List teammates',
    listInvitations: 'List invitations',
    revokeInvitation: 'Revoke an invitation',
    setRole: 'Set a role',
    revokeAccess: 'Revoke access',
    removeTeammate: 'Remove a teammate',
    setTeamRole: 'Set a team role',
    listRoles: 'List roles',
  },
  errors: {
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
    invitation_no_passkey: 'None of the servers in this invitation use passkeys.',
    session_required: 'Sign in first.',
    cross_site: 'A request from another site was refused.',
    sign_in_expired: 'The sign-in expired. Try again.',
    passkey_unknown: 'This passkey is not registered in the team.',
    passkey_failed: 'The passkey could not be verified.',
    passkey_registered: 'This passkey is already registered.',
    registration_expired: 'The passkey registration expired. Try again.',
    email_required: 'Type your email to become the owner.',
    too_many_registrations:
      'Too many registrations with this invitation. Ask an admin for a new one.',
    too_many_attempts: 'Too many attempts. Wait a minute.',
    unexpected: 'Something went wrong. Try again.',
  },
  confirm: {
    hint: 'Submit to confirm, or decline to change nothing.',
    teammate: ({ who, device, registeredAt, roles }) =>
      `Confirm that the passkey registered${device ? ` from ${device}` : ''} ` +
      `${ago(registeredAt, 'en', 'just now')} is ${who}? They will join as ` +
      `${list(
        roles.map(({ role, server }) => `${role} on ${server}`),
        'en',
      )}.`,
    revokeInvitation: ({ email }) => `Revoke the invitation for ${email}?`,
    setRole: ({ email, role, server, current }) =>
      `Make ${email} ${role} on ${server}${current ? ` (now ${current})` : ''}?`,
    revokeAccess: ({ email, server }) =>
      `Remove ${email}'s access to ${server}? Their agents lose it on the next request.`,
    removeTeammate: ({ email }) =>
      `Remove ${email} from the team? They lose access to every server right away.`,
    handOverOwnership: ({ email }) => `Hand over ownership to ${email}? You become an admin.`,
    makeAdmin: ({ email }) => `Make ${email} an admin of the team?`,
    removeAdmin: ({ email }) => `Take away ${email}'s admin role?`,
  },
}

const es: IMcpTeamMessages = {
  titles: {
    inviteTeammate: 'Invitar al equipo',
    confirmTeammate: 'Confirmar un registro',
    listTeammates: 'Ver el equipo',
    listInvitations: 'Ver las invitaciones',
    revokeInvitation: 'Revocar una invitación',
    setRole: 'Asignar un rol',
    revokeAccess: 'Quitar el acceso',
    removeTeammate: 'Sacar del equipo',
    setTeamRole: 'Cambiar el rol en el equipo',
    listRoles: 'Ver los roles',
  },
  errors: {
    invalid_request: 'La solicitud no es válida. Vuelve a empezar desde tu agente.',
    invalid_client: 'La aplicación que pide acceso no está registrada o no se pudo verificar.',
    invalid_redirect_uri: 'La aplicación pidió volver a una dirección que no registró.',
    request_expired: 'Esta solicitud venció. Vuelve a empezar desde tu agente.',
    no_access: 'No tienes acceso a este servidor. Pídele un rol a un admin de tu equipo.',
    not_a_member: 'No eres miembro de este equipo. Pídele a un admin que te invite.',
    invitation_invalid: 'Este enlace de invitación no es válido.',
    invitation_expired: 'Esta invitación venció. Pídele una nueva a un admin.',
    invitation_revoked: 'Esta invitación fue revocada.',
    invitation_used: 'Esta invitación ya se usó.',
    invitation_no_passkey: 'Ninguno de los servidores de esta invitación usa passkeys.',
    session_required: 'Primero inicia sesión.',
    cross_site: 'Se rechazó una solicitud que venía de otro sitio.',
    sign_in_expired: 'El inicio de sesión venció. Inténtalo de nuevo.',
    passkey_unknown: 'Esta passkey no está registrada en el equipo.',
    passkey_failed: 'No se pudo verificar la passkey.',
    passkey_registered: 'Esta passkey ya está registrada.',
    registration_expired: 'El registro de la passkey venció. Inténtalo de nuevo.',
    email_required: 'Escribe tu correo para quedar a cargo del equipo.',
    too_many_registrations:
      'Hay demasiados registros con esta invitación. Pídele una nueva a un admin.',
    too_many_attempts: 'Demasiados intentos. Espera un minuto.',
    unexpected: 'Algo salió mal. Inténtalo de nuevo.',
  },
  confirm: {
    hint: 'Envía para confirmar, o rechaza para no cambiar nada.',
    teammate: ({ who, device, registeredAt, roles }) =>
      `¿Confirmas que la passkey registrada${device ? ` desde ${device}` : ''} ` +
      `${ago(registeredAt, 'es', 'hace un momento')} es de ${who}? Entrará como ` +
      `${list(
        roles.map(({ role, server }) => `${role} en ${server}`),
        'es',
      )}.`,
    revokeInvitation: ({ email }) => `¿Revocar la invitación de ${email}?`,
    setRole: ({ email, role, server, current }) =>
      `¿Dar a ${email} el rol ${role} en ${server}${current ? ` (ahora: ${current})` : ''}?`,
    revokeAccess: ({ email, server }) =>
      `¿Quitarle a ${email} el acceso a ${server}? Sus agentes lo pierden en la siguiente solicitud.`,
    removeTeammate: ({ email }) =>
      `¿Sacar a ${email} del equipo? Pierde el acceso a todos los servidores de inmediato.`,
    handOverOwnership: ({ email }) => `¿Pasarle el equipo a ${email}? Quedas como admin.`,
    makeAdmin: ({ email }) => `¿Hacer admin del equipo a ${email}?`,
    removeAdmin: ({ email }) => `¿Quitarle a ${email} el rol de admin?`,
  },
}

/** The built-in texts, by language. */
export const MCP_TEAM_MESSAGES: Readonly<Record<McpTeamLanguage, IMcpTeamMessages>> = { en, es }
