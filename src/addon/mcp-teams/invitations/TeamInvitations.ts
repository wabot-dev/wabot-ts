import { randomInt } from 'node:crypto'

import { injectable } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Logger } from '@/core/logger'
import { McpTeamError } from '../errors'
import { McpTeamRegistry } from '../McpTeamRegistry'
import { TeamPasskeyRepository } from '../members/TeamPasskey'
import { TeamMember } from '../members/TeamMember'
import { auditTeam, TeamAdminError, TeamMembership } from '../members/TeamMembership'
import { TeamPages } from '../pages/TeamPages'
import { TeamPasskeys } from '../passkeys/TeamPasskeys'
import { CHALLENGE_SECONDS, type ITeamSession, TeamSessions } from '../session/TeamSessions'
import { isEmail, randomToken, sha256 } from '../util'
import { TeamInvitation, TeamInvitationRepository } from './TeamInvitation'
import { TeamJoinRequest, TeamJoinRequestRepository } from './TeamJoinRequest'

const logger = new Logger('wabot:mcp-teams')

export const INVITATION_DAYS = 7
export const OWNER_LINK_HOURS = 24
/** Registrations waiting for confirmation per invitation: enough for retries, not for spam. */
export const MAX_PENDING_PER_INVITATION = 5

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** A short code to read out loud: no 0/O or 1/I. */
function generateCode(): string {
  let code = ''
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return `${code.slice(0, 3)}-${code.slice(3)}`
}

export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** What the join page shows about an invitation. */
export interface IInvitationInfo {
  status: 'open' | 'expired' | 'revoked' | 'used'
  /** `owner`: the first-start link; the person types their email and name. */
  kind: 'member' | 'owner'
  email?: string
  name?: string
  roles: { server: string; title?: string; role: string }[]
  expiresAt: string
  /** Ways to sign in on the invited servers (every source, for the owner link). */
  sources: string[]
  /** This browser's registration, if it made one. */
  joinRequest?: { status: 'pending' | 'confirmed' | 'rejected'; code?: string }
}

export type JoinStatus = 'none' | 'pending' | 'confirmed' | 'rejected' | 'expired' | 'revoked'

export interface IPendingConfirmation {
  request: TeamJoinRequest
  invitation: TeamInvitation
}

@injectable()
export class TeamInvitations {
  constructor(
    private readonly invitations: TeamInvitationRepository,
    private readonly joinRequests: TeamJoinRequestRepository,
    private readonly passkeyRepository: TeamPasskeyRepository,
    private readonly membership: TeamMembership,
    private readonly registry: McpTeamRegistry,
    private readonly pages: TeamPages,
    private readonly passkeys: TeamPasskeys,
    private readonly sessions: TeamSessions,
    private readonly locker: Locker,
  ) {}

  private link(token: string): string {
    return this.pages.url('join', { token })
  }

  /** Invite one person (by email) with a role on one or more servers. */
  async create(input: {
    email: string
    name?: string
    roles: Record<string, string>
    createdBy: string
    days?: number
  }): Promise<{ invitation: TeamInvitation; link: string }> {
    if (!isEmail(input.email)) throw new TeamAdminError(`'${input.email}' is not an email`)
    const email = TeamMember.normalizeEmail(input.email)
    const entries = Object.entries(input.roles)
    if (entries.length === 0)
      throw new TeamAdminError('Give the person a role on at least one server')
    for (const [server, role] of entries) this.membership.validateRole(server, role)
    if (await this.membership.findActive(email)) {
      throw new TeamAdminError(`${email} is already a member: use setRole to change their roles`)
    }
    // One open invitation per person: a new one replaces the old link.
    for (const previous of await this.invitations.findByEmailAndStatus(email, 'open')) {
      previous.revoke()
      await this.invitations.update(previous)
    }
    const days = Math.min(Math.max(input.days ?? INVITATION_DAYS, 1), 30)
    const token = randomToken(32)
    const invitation = new TeamInvitation({
      tokenHash: sha256(token),
      kind: 'member',
      email,
      name: input.name?.trim() || undefined,
      roles: input.roles,
      createdBy: input.createdBy,
      expiresAt: Date.now() + days * 24 * 60 * 60 * 1000,
      status: 'open',
    })
    await this.invitations.create(invitation)
    return { invitation, link: this.link(token) }
  }

  /**
   * While the team has no owner: a new single-use owner link (24 h), revoking
   * earlier ones. `undefined` once there is an owner.
   */
  async ownerLink(): Promise<string | undefined> {
    if (await this.membership.hasOwner()) return undefined
    for (const previous of await this.invitations.findByKindAndStatus('owner', 'open')) {
      previous.revoke()
      await this.invitations.update(previous)
    }
    const token = randomToken(32)
    await this.invitations.create(
      new TeamInvitation({
        tokenHash: sha256(token),
        kind: 'owner',
        roles: {},
        expiresAt: Date.now() + OWNER_LINK_HOURS * 60 * 60 * 1000,
        status: 'open',
      }),
    )
    return this.link(token)
  }

  async byToken(token: string): Promise<TeamInvitation | undefined> {
    if (!token) return undefined
    return (await this.invitations.findOneByTokenHash(sha256(token))) ?? undefined
  }

  private statusOf(invitation: TeamInvitation): IInvitationInfo['status'] {
    if (invitation.status !== 'open') return invitation.status
    return invitation.isExpired() ? 'expired' : 'open'
  }

  private async ownRequest(
    invitation: TeamInvitation,
    session: ITeamSession | undefined,
  ): Promise<TeamJoinRequest | undefined> {
    if (!session) return undefined
    const mine = (await this.joinRequests.findByInvitationId(invitation.id)).filter(
      (request) => request.sessionId === session.sid,
    )
    return mine.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]
  }

  async describe(token: string, session: ITeamSession | undefined): Promise<IInvitationInfo> {
    const invitation = await this.byToken(token)
    if (!invitation) throw new McpTeamError('invitation_invalid', 404)
    const servers = invitation.kind === 'owner' ? this.registry.all() : undefined
    const roles = Object.entries(invitation.roles).map(([server, role]) => ({
      server,
      title: this.registry.get(server)?.title,
      role,
    }))
    const sources = [
      ...new Set(
        (servers ?? roles.map((r) => this.registry.get(r.server)).filter((s) => !!s)).flatMap(
          (server) => server!.sources,
        ),
      ),
    ]
    const request = await this.ownRequest(invitation, session)
    const code =
      request && session?.joinCode?.requestId === request.id ? session.joinCode.code : undefined
    return {
      status: this.statusOf(invitation),
      kind: invitation.kind,
      ...(invitation.email ? { email: invitation.email } : {}),
      ...(invitation.name ? { name: invitation.name } : {}),
      roles,
      expiresAt: invitation.expiresAt.toISOString(),
      sources,
      ...(request ? { joinRequest: { status: request.status, ...(code ? { code } : {}) } } : {}),
    }
  }

  private async usable(token: string): Promise<TeamInvitation> {
    const invitation = await this.byToken(token)
    if (!invitation) throw new McpTeamError('invitation_invalid', 404)
    const status = this.statusOf(invitation)
    if (status !== 'open') throw new McpTeamError(`invitation_${status}`, 410)
    return invitation
  }

  /** Start registering a passkey with an invitation. The owner link takes the email and name here. */
  async startPasskeyJoin(
    token: string,
    input: { email?: unknown; name?: unknown },
    session: ITeamSession,
  ): Promise<Record<string, unknown>> {
    const invitation = await this.usable(token)
    if (invitation.kind === 'member') {
      const servers = Object.keys(invitation.roles).map((name) => this.registry.get(name))
      if (!servers.some((server) => server?.sources.includes('passkey'))) {
        throw new McpTeamError(
          'invitation_invalid',
          400,
          'None of the invited servers use passkeys',
        )
      }
    }
    let email = invitation.email
    let name = invitation.name
    if (invitation.kind === 'owner') {
      if (!isEmail(input.email)) {
        throw new McpTeamError('invalid_request', 400, 'Type your email to become the owner')
      }
      email = TeamMember.normalizeEmail(input.email)
      name =
        typeof input.name === 'string' && input.name.trim()
          ? input.name.trim().slice(0, 100)
          : undefined
    }
    const start = await this.passkeys.registrationOptions({ email: email!, name })
    session.challenge = {
      value: start.challenge,
      purpose: 'join',
      invitationId: invitation.id,
      email,
      name,
      userId: start.userId,
      expiresAt: Date.now() + CHALLENGE_SECONDS * 1000,
    }
    return start.options
  }

  /**
   * Finish the passkey registration. The owner link creates the owner right
   * away; any other invitation leaves the registration pending, with a code
   * the person passes to an admin. Returns the session to write.
   */
  async finishPasskeyJoin(
    token: string,
    response: unknown,
    session: ITeamSession,
    device: string | undefined,
  ): Promise<{ status: 'confirmed' | 'pending'; code?: string; session: ITeamSession }> {
    const invitation = await this.usable(token)
    const challenge = session.challenge
    if (
      !challenge ||
      challenge.purpose !== 'join' ||
      challenge.invitationId !== invitation.id ||
      challenge.expiresAt < Date.now()
    ) {
      throw new McpTeamError('invalid_request', 400, 'The passkey registration expired: try again')
    }
    session.challenge = undefined
    const credential = await this.passkeys.verifyRegistration(response, challenge.value)
    if (!credential)
      throw new McpTeamError('invalid_request', 400, 'The passkey could not be verified')
    if (await this.passkeyRepository.findOneByCredentialId(credential.credentialId)) {
      throw new McpTeamError('invalid_request', 409, 'This passkey is already registered')
    }

    if (invitation.kind === 'owner') {
      return this.locker.withKey('mcp-teams:owner').run(async () => {
        const current = await this.invitations.find(invitation.id)
        if (!current?.isUsable() || (await this.membership.hasOwner())) {
          throw new McpTeamError('invitation_used', 410)
        }
        const member = await this.membership.addWithPasskey({
          email: challenge.email!,
          name: challenge.name,
          emailCheckedBy: 'self',
          teamRole: 'owner',
          roles: {},
          credential,
          device,
        })
        current.use(member.id)
        await this.invitations.update(current)
        logger.info(`MCP Teams: ${member.email} is now the owner`)
        return {
          status: 'confirmed' as const,
          session: this.sessions.signIn(session, member.id, 'passkey'),
        }
      })
    }

    const pending = (await this.joinRequests.findByInvitationId(invitation.id)).filter(
      (request) => request.status === 'pending',
    )
    if (pending.length >= MAX_PENDING_PER_INVITATION) {
      throw new McpTeamError(
        'invalid_request',
        429,
        'Too many registrations with this invitation: ask your admin for a new one',
      )
    }
    const code = generateCode()
    const request = new TeamJoinRequest({
      invitationId: invitation.id,
      codeHash: sha256(normalizeCode(code)),
      credential,
      device,
      sessionId: session.sid,
      status: 'pending',
    })
    await this.joinRequests.create(request)
    session.joinCode = { requestId: request.id, code }
    return { status: 'pending', code, session }
  }

  /** The join page's polling: signs the browser in once an admin confirms its registration. */
  async status(
    token: string,
    session: ITeamSession | undefined,
  ): Promise<{ status: JoinStatus; session?: ITeamSession }> {
    const invitation = await this.byToken(token)
    if (!invitation) return { status: 'none' }
    const request = await this.ownRequest(invitation, session)
    if (request?.status === 'confirmed' && request.memberId && session) {
      if (session.memberId === request.memberId) return { status: 'confirmed' }
      const member = await this.membership.findActiveById(request.memberId)
      if (!member) return { status: 'revoked' }
      const next = this.sessions.signIn(session, member.id, 'passkey')
      return { status: 'confirmed', session: next }
    }
    if (invitation.kind === 'owner' && session?.memberId && invitation.status === 'used') {
      return { status: 'confirmed' }
    }
    const status = this.statusOf(invitation)
    if (status === 'expired' || status === 'revoked') return { status }
    if (!request) return { status: 'none' }
    return {
      status: request.status === 'pending' && status === 'used' ? 'rejected' : request.status,
    }
  }

  /** The registration a code points to, for the admin to see before confirming. */
  async pendingByCode(code: string): Promise<IPendingConfirmation> {
    const normalized = normalizeCode(code)
    if (normalized.length !== 6)
      throw new TeamAdminError('The code has 6 letters and digits, like K7P-4QX')
    const candidates: IPendingConfirmation[] = []
    for (const request of await this.joinRequests.findByCodeHashAndStatus(
      sha256(normalized),
      'pending',
    )) {
      const invitation = await this.invitations.find(request.invitationId)
      if (invitation?.isUsable()) candidates.push({ request, invitation })
    }
    if (candidates.length === 0) {
      throw new TeamAdminError(`No registration is waiting with the code ${code}`)
    }
    if (candidates.length > 1) {
      throw new TeamAdminError(
        'That code matches two registrations: ask the person to register again',
      )
    }
    return candidates[0]!
  }

  /** Confirm a registration: the person joins with the invitation's roles. */
  async confirm(pending: IPendingConfirmation, admin: TeamMember): Promise<TeamMember> {
    return this.locker.withKey(`mcp-teams:invitation:${pending.invitation.id}`).run(async () => {
      const invitation = await this.invitations.find(pending.invitation.id)
      const request = await this.joinRequests.find(pending.request.id)
      if (!invitation?.isUsable() || request?.status !== 'pending') {
        throw new TeamAdminError('That registration is no longer waiting')
      }
      const member = await this.membership.addWithPasskey({
        email: invitation.email!,
        name: invitation.name,
        emailCheckedBy: 'admin',
        roles: invitation.roles,
        credential: request.credential,
        device: request.device,
        assignedBy: admin.id,
      })
      invitation.use(member.id)
      await this.invitations.update(invitation)
      request.confirm(member.id, admin.id)
      await this.joinRequests.update(request)
      for (const other of await this.joinRequests.findByInvitationId(invitation.id)) {
        if (other.id === request.id || other.status !== 'pending') continue
        other.reject(admin.id)
        await this.joinRequests.update(other)
      }
      await auditTeam('registration_confirmed', member.id, { by: admin.id })
      return member
    })
  }

  async open(): Promise<{ invitation: TeamInvitation; pending: TeamJoinRequest[] }[]> {
    const open = (await this.invitations.findByStatus('open')).filter(
      (invitation) => invitation.kind === 'member' && !invitation.isExpired(),
    )
    const result = []
    for (const invitation of open) {
      const pending = (await this.joinRequests.findByInvitationId(invitation.id)).filter(
        (request) => request.status === 'pending',
      )
      result.push({ invitation, pending })
    }
    return result
  }

  /** Revoke the open invitations for an email. Returns how many. */
  async revoke(email: string): Promise<number> {
    let count = 0
    for (const invitation of await this.invitations.findByEmailAndStatus(
      TeamMember.normalizeEmail(email),
      'open',
    )) {
      invitation.revoke()
      await this.invitations.update(invitation)
      count++
    }
    if (count > 0) await auditTeam('invitation_revoked', TeamMember.normalizeEmail(email))
    return count
  }
}
