import { randomBytes } from 'node:crypto'

import { singleton } from '@/core/injection'
import { isMissingPackageError } from '@/feature/project-runner/isMissingPackageError'
import { McpTeamConfig } from '../McpTeamConfig'
import { type ITeamPasskeyCredential } from '../members/TeamPasskey'

type SimpleWebAuthn = typeof import('@simplewebauthn/server')

let loading: Promise<SimpleWebAuthn> | undefined

/** `@simplewebauthn/server`, loaded on first use: only apps with passkeys install it. */
function simpleWebAuthn(): Promise<SimpleWebAuthn> {
  loading ??= import('@simplewebauthn/server').catch((err) => {
    loading = undefined
    if (isMissingPackageError(err, '@simplewebauthn/server')) {
      throw new Error(
        'MCP Teams passkeys need @simplewebauthn/server: npm install @simplewebauthn/server',
      )
    }
    throw err
  })
  return loading
}

/** Load it now, so a missing package shows at startup instead of at the first sign-in. */
export function preloadPasskeys(): Promise<unknown> {
  return simpleWebAuthn()
}

export interface IRegistrationStart {
  options: Record<string, unknown>
  challenge: string
  userId: string
}

/**
 * The WebAuthn ceremonies, with SimpleWebAuthn. The relying party is the
 * team's origin (`MCP_TEAMS_URL`): passkeys only work on that domain, so it
 * must be the final one before anyone registers.
 */
@singleton()
export class TeamPasskeys {
  readonly rpId: string
  readonly origin: string

  constructor(config: McpTeamConfig) {
    this.origin = config.url
    this.rpId = new URL(config.url).hostname
  }

  async registrationOptions(user: { email: string; name?: string }): Promise<IRegistrationStart> {
    const { generateRegistrationOptions } = await simpleWebAuthn()
    const userId = new Uint8Array(randomBytes(16))
    const options = await generateRegistrationOptions({
      rpName: this.rpId,
      rpID: this.rpId,
      userName: user.email,
      userDisplayName: user.name ?? user.email,
      userID: userId,
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
      timeout: 5 * 60 * 1000,
    })
    return {
      options: options as unknown as Record<string, unknown>,
      challenge: options.challenge,
      userId: Buffer.from(userId).toString('base64url'),
    }
  }

  /** The verified credential, or `undefined` if the response does not check out. */
  async verifyRegistration(
    response: unknown,
    challenge: string,
  ): Promise<ITeamPasskeyCredential | undefined> {
    const { verifyRegistrationResponse } = await simpleWebAuthn()
    let result
    try {
      result = await verifyRegistrationResponse({
        response: response as any,
        expectedChallenge: challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        requireUserVerification: false,
      })
    } catch {
      return undefined
    }
    if (!result.verified) return undefined
    const info = result.registrationInfo
    return {
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey).toString('base64url'),
      counter: info.credential.counter,
      transports: info.credential.transports,
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
      aaguid: info.aaguid,
    }
  }

  async authenticationOptions(): Promise<{ options: Record<string, unknown>; challenge: string }> {
    const { generateAuthenticationOptions } = await simpleWebAuthn()
    const options = await generateAuthenticationOptions({
      rpID: this.rpId,
      userVerification: 'preferred',
      timeout: 5 * 60 * 1000,
    })
    return { options: options as unknown as Record<string, unknown>, challenge: options.challenge }
  }

  /** The new signature counter, or `undefined` if the assertion does not check out. */
  async verifyAuthentication(
    response: unknown,
    challenge: string,
    credential: { credentialId: string; publicKey: string; counter: number; transports?: string[] },
  ): Promise<number | undefined> {
    const { verifyAuthenticationResponse } = await simpleWebAuthn()
    try {
      const result = await verifyAuthenticationResponse({
        response: response as any,
        expectedChallenge: challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        credential: {
          id: credential.credentialId,
          publicKey: new Uint8Array(Buffer.from(credential.publicKey, 'base64url')),
          counter: credential.counter,
          transports: credential.transports as any,
        },
        requireUserVerification: false,
      })
      return result.verified ? result.authenticationInfo.newCounter : undefined
    } catch {
      return undefined
    }
  }
}
