import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  type RegistrationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type AuthenticatorTransport
} from '@simplewebauthn/server'
import { UniqueViolationError } from 'objection'
import { BadRequest, Conflict, NotFound } from '@shared/backend'
import { Passkey } from './model'
import { getWebAuthnConfig, type WebAuthnConfig } from './config'
import type { Env } from '@/config/env'
import type { UserService } from '@/user/service'
import { WalletAddress } from '@/walletAddress/model'
import type { RhyzaAdminClient } from '@/rhyza/admin-client'

/** How long the user has to complete the browser prompt. */
export const REGISTRATION_TIMEOUT_MS = 5 * 60 * 1000

interface IPasskeyService {
  generateRegistrationOptions(
    userId: string
  ): Promise<PublicKeyCredentialCreationOptionsJSON>
  verifyRegistration(args: VerifyRegistrationArgs): Promise<Passkey>
  list(userId: string): Promise<Passkey[]>
  remove(userId: string, id: string): Promise<void>
  findByCredentialId(credentialId: string): Promise<Passkey | undefined>
  updateCounter(id: string, counter: number): Promise<void>
  syncToWalletAddress(userId: string, walletAddressId: string): Promise<void>
}

interface VerifyRegistrationArgs {
  userId: string
  nickname: string
  response: RegistrationResponseJSON
  expectedChallenge?: string
}

export class PasskeyService implements IPasskeyService {
  private config: WebAuthnConfig

  constructor(
    env: Env,
    private userService: UserService,
    private rhyzaAdminClient: RhyzaAdminClient
  ) {
    this.config = getWebAuthnConfig(env)
  }

  async generateRegistrationOptions(
    userId: string
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const user = await this.userService.getById(userId)
    if (!user) throw new NotFound('User not found')

    const existing = await Passkey.query().where({ userId })

    return generateRegistrationOptions({
      rpID: this.config.rpId,
      rpName: this.config.rpName,
      userName: user.email,
      userDisplayName:
        [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email,
      timeout: REGISTRATION_TIMEOUT_MS,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: existing.map((p) => ({
        id: p.credentialId,
        transports: (p.transports ?? undefined) as
          | AuthenticatorTransport[]
          | undefined
      })),
      authenticatorSelection: {
        // SPC payment credentials must live on a platform authenticator
        authenticatorAttachment: 'platform',
        residentKey: 'required',
        userVerification: 'required'
      }
    })
  }

  async verifyRegistration({
    userId,
    nickname,
    response,
    expectedChallenge
  }: VerifyRegistrationArgs): Promise<Passkey> {
    if (!expectedChallenge) {
      throw new BadRequest(
        'No passkey registration in progress. Please try again.'
      )
    }

    let verification
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: this.config.origins,
        expectedRPID: this.config.rpId,
        requireUserVerification: true
      })
    } catch {
      throw new BadRequest('Passkey registration could not be verified.')
    }

    if (!verification.verified || !verification.registrationInfo) {
      throw new BadRequest('Passkey registration could not be verified.')
    }

    const { credential } = verification.registrationInfo

    let passkey: Passkey
    try {
      passkey = await Passkey.query().insertAndFetch({
        userId,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter,
        transports: credential.transports ?? response.response.transports ?? [],
        nickname
      })
    } catch (e) {
      if (e instanceof UniqueViolationError)
        throw new BadRequest('This passkey is already registered.')
      throw e
    }

    // Rhyza verifies SPC assertions, so it needs the public key on every
    // wallet address of the user. If that fails, don't keep a passkey the
    // user could not use.
    const walletAddressIds = await this.listWalletAddressIds(userId)
    try {
      await Promise.all(
        walletAddressIds.map((id) => this.pushToRhyza(id, passkey))
      )
    } catch (e) {
      const revoked = await Promise.allSettled(
        walletAddressIds.map((id) => this.revokeAtRhyza(id, passkey))
      )
      // Forget it only if Rhyza no longer accepts it anywhere. Otherwise keep
      // it listed, so the user can remove it, which retries the revoke.
      if (revoked.every((r) => r.status === 'fulfilled')) {
        await passkey.$query().delete()
      }
      throw e
    }

    return passkey
  }

  async list(userId: string): Promise<Passkey[]> {
    return Passkey.query().where({ userId }).orderBy('createdAt', 'desc')
  }

  async remove(userId: string, id: string): Promise<void> {
    const passkey = await Passkey.query().findOne({ id, userId })
    if (!passkey) throw new NotFound('Passkey not found')

    // Revoke at Rhyza first and let a failure abort the removal: a passkey
    // that is gone here but still valid there could still approve payments.
    // The user can retry, and revoking is idempotent.
    const walletAddressIds = await this.listWalletAddressIds(userId)
    await Promise.all(
      walletAddressIds.map((walletAddressId) =>
        this.revokeAtRhyza(walletAddressId, passkey)
      )
    )
    await passkey.$query().delete()
  }

  /**
   * Pushes all of a user's passkeys to one wallet address. Called when a
   * wallet address is created or reactivated. Registering is idempotent.
   */
  async syncToWalletAddress(
    userId: string,
    walletAddressId: string
  ): Promise<void> {
    const passkeys = await Passkey.query().where({ userId })
    await Promise.all(passkeys.map((p) => this.pushToRhyza(walletAddressId, p)))
  }

  private async listWalletAddressIds(userId: string): Promise<string[]> {
    const walletAddresses = await WalletAddress.query()
      .where('walletAddresses.active', true)
      .joinRelated('account')
      .where('account.userId', userId)
    return walletAddresses.map((w) => w.id)
  }

  private async pushToRhyza(
    walletAddressId: string,
    passkey: Passkey
  ): Promise<void> {
    await this.rhyzaAdminClient
      .registerWalletAddressPasskey(walletAddressId, {
        credentialId: passkey.credentialId,
        publicKey: passkey.publicKey,
        rpId: this.config.rpId,
        transports: passkey.transports ?? undefined
      })
      .catch((e) => {
        // Already registered there, which is the state we want.
        if (!(e instanceof Conflict)) throw e
      })
  }

  private async revokeAtRhyza(
    walletAddressId: string,
    passkey: Passkey
  ): Promise<void> {
    await this.rhyzaAdminClient
      .revokeWalletAddressPasskey(walletAddressId, passkey.credentialId)
      .catch((e) => {
        // Already unknown to Rhyza, which is the state we want.
        if (!(e instanceof NotFound)) throw e
      })
  }

  async findByCredentialId(credentialId: string): Promise<Passkey | undefined> {
    return Passkey.query().findOne({ credentialId })
  }

  async updateCounter(id: string, counter: number): Promise<void> {
    await Passkey.query().patch({ counter }).where({ id })
  }
}
