import { Entity, type IEntityData } from '@/core/entity'

/** Team-level roles: fixed, unlike the per-server roles each `@mcpTeam` defines. */
export type TeamRole = 'owner' | 'admin'

export type TeamEmailCheck = 'provider' | 'admin' | 'self'

/** Values the app can keep per member (`attributes`): plain, storable data. */
export type TeamAttributes = Record<string, string | number | boolean | null | string[]>

export interface ITeamMemberData extends IEntityData {
  /** Lower-cased. The identity the admin invited, or the one a provider verified. */
  email: string
  /**
   * Who vouches for the email: an identity provider that verified it, the
   * admin who confirmed the person (passkey sign-ups), or nobody (the owner
   * typed it with the first-start link). Only a provider-checked email links
   * a new identity on its own.
   */
  emailCheckedBy: TeamEmailCheck
  name?: string
  /** `owner` or `admin`; absent for everyone else. */
  teamRole?: TeamRole
  status: 'active' | 'removed'
  /** The app's own data about the member (region, employee id…). */
  attributes: TeamAttributes
  /** Last time one of their agents got a token. */
  lastSeenAt?: number
  /**
   * IANA time zone (`America/Bogota`) their browser reported when they joined
   * or last signed in with a passkey.
   */
  timeZone?: string
}

/** A person in the app's team, whatever agent or identity they connect with. */
export class TeamMember extends Entity<ITeamMemberData> {
  static normalizeEmail(email: string): string {
    return email.trim().toLowerCase()
  }

  get email(): string {
    return this.data.email
  }

  get emailCheckedBy(): TeamEmailCheck {
    return this.data.emailCheckedBy
  }

  get name(): string | undefined {
    return this.data.name
  }

  get teamRole(): TeamRole | undefined {
    return this.data.teamRole
  }

  get isActive(): boolean {
    return this.data.status === 'active'
  }

  get attributes(): TeamAttributes {
    return this.data.attributes
  }

  get lastSeenAt(): Date | undefined {
    return this.data.lastSeenAt ? new Date(this.data.lastSeenAt) : undefined
  }

  get timeZone(): string | undefined {
    return this.data.timeZone
  }

  /** Whether it changed: the browser they signed in with is somewhere else now. */
  setTimeZone(timeZone: string | undefined): boolean {
    if (!timeZone || timeZone === this.data.timeZone) return false
    this.data.timeZone = timeZone
    return true
  }

  seen(now = Date.now()): void {
    this.data.lastSeenAt = now
  }

  setAttributes(attributes: TeamAttributes): void {
    this.data.attributes = attributes
  }

  /** Bring back a removed member, joining again with a new invitation. */
  rejoin(data: { name?: string; emailCheckedBy: TeamEmailCheck }): void {
    this.data.status = 'active'
    this.data.teamRole = undefined
    this.data.name = data.name ?? this.data.name
    this.data.emailCheckedBy = data.emailCheckedBy
  }

  setTeamRole(teamRole: TeamRole | undefined): void {
    this.data.teamRole = teamRole
  }

  remove(): void {
    this.data.status = 'removed'
    this.data.teamRole = undefined
  }

  override validate(): void {
    super.validate()
    if (!this.data.email) throw new Error('A team member needs an email')
    if (this.data.email !== TeamMember.normalizeEmail(this.data.email)) {
      throw new Error('A team member email must be normalized (TeamMember.normalizeEmail)')
    }
  }
}
