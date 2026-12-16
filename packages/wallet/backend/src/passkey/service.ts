import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  type RegistrationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type AuthenticatorTransport
} from '@simplewebauthn/server'
import { randomUUID } from 'crypto'
import { UniqueViolationError } from 'objection'
import {
  BadRequest,
  BaseError,
  Cache,
  Conflict,
  NotFound,
  RedisClient
} from '@shared/backend'
import { PASSKEY_NOT_STORED } from '@wallet/shared'
import { Passkey } from './model'
import { getWebAuthnConfig, type WebAuthnConfig } from './config'
import type { Env } from '@/config/env'
import type { UserService } from '@/user/service'
import { WalletAddress } from '@/walletAddress/model'
import type { RhyzaAdminClient } from '@/rhyza/admin-client'

/** How long the user has to complete the browser prompt. */
export const REGISTRATION_TIMEOUT_MS = 5 * 60 * 1000

/**
 * The per-user lock outlives the slowest operation it guards: a few rounds of
 * parallel Rhyza calls, each bounded by the HTTP client's timeout.
 */
const LOCK_TTL_S = 60
const LOCK_WAIT_MS = 30_000
const LOCK_POLL_MS = 100

/**
 * Error for a registration the wallet did not keep, at Rhyza or here. The
 * frontend may then remove the credential from the device; for any other
 * error it must not, as the credential may still be registered.
 */
export class PasskeyNotStored extends BaseError {
  constructor(statusCode: number, message: string) {
    super(statusCode, message, { credential: PASSKEY_NOT_STORED })
  }
}

const notStored = (e: unknown): PasskeyNotStored =>
  e instanceof BaseError
    ? new PasskeyNotStored(e.statusCode, e.message)
    : new PasskeyNotStored(
        500,
        'We could not register your passkey. Please try again.'
      )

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
}

export class PasskeyService implements IPasskeyService {
  private config: WebAuthnConfig
  private challenges: Cache<true>
  private locks: Cache<{ token: string }>

  constructor(
    env: Env,
    private userService: UserService,
    private rhyzaAdminClient: RhyzaAdminClient,
    redisClient: RedisClient
  ) {
    this.config = getWebAuthnConfig(env)
    this.challenges = new Cache<true>(redisClient, 'PasskeyChallenges')
    this.locks = new Cache<{ token: string }>(redisClient, 'PasskeyLocks')
  }

  async generateRegistrationOptions(
    userId: string
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const user = await this.userService.getById(userId)
    if (!user) throw new NotFound('User not found')

    const existing = await Passkey.query().where({ userId })

    const options = await generateRegistrationOptions({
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

    // Kept server-side, not in the cookie session: a cookie can be replayed,
    // so deleting the challenge from it would not make it single use.
    await this.challenges.set(
      this.challengeKey(userId, options.challenge),
      true,
      { expiry: REGISTRATION_TIMEOUT_MS / 1000 }
    )

    return options
  }

  async verifyRegistration({
    userId,
    nickname,
    response
  }: VerifyRegistrationArgs): Promise<Passkey> {
    const expectedChallenge = await this.consumeChallenge(userId, response)
    if (!expectedChallenge) {
      throw new PasskeyNotStored(
        400,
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
      throw new PasskeyNotStored(
        400,
        'Passkey registration could not be verified.'
      )
    }

    if (!verification.verified || !verification.registrationInfo) {
      throw new PasskeyNotStored(
        400,
        'Passkey registration could not be verified.'
      )
    }

    const { credential } = verification.registrationInfo

    return this.withUserLock(userId, async () => {
      let passkey: Passkey
      try {
        passkey = await Passkey.query().insertAndFetch({
          userId,
          credentialId: credential.id,
          publicKey: Buffer.from(credential.publicKey).toString('base64url'),
          counter: credential.counter,
          transports:
            credential.transports ?? response.response.transports ?? [],
          nickname
        })
      } catch (e) {
        // Not PasskeyNotStored: this credential is registered already.
        if (e instanceof UniqueViolationError)
          throw new BadRequest('This passkey is already registered.')
        throw e
      }

      // Rhyza verifies SPC assertions, so it needs the public key on every
      // active wallet address of the user. If that fails, don't keep a
      // passkey the user could not use.
      const walletAddressIds = await this.listWalletAddressIds(userId)
      // Let every push settle before compensating: a revoke that overtakes a
      // pending push would find nothing, and the push would then land.
      const pushed = await Promise.allSettled(
        walletAddressIds.map((id) => this.pushToRhyza(id, passkey))
      )
      const failed = pushed.find(
        (r): r is PromiseRejectedResult => r.status === 'rejected'
      )
      if (failed) {
        const revoked = await Promise.allSettled(
          walletAddressIds.map((id) => this.revokeAtRhyza(id, passkey))
        )
        // Forget it only if Rhyza no longer accepts it anywhere. Otherwise
        // keep it listed, so the user can remove it, which retries the
        // revoke.
        if (revoked.every((r) => r.status === 'fulfilled')) {
          await passkey.$query().delete()
          throw notStored(failed.reason)
        }
        throw failed.reason
      }

      return passkey
    })
  }

  async list(userId: string): Promise<Passkey[]> {
    return Passkey.query().where({ userId }).orderBy('createdAt', 'desc')
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.withUserLock(userId, async () => {
      const passkey = await Passkey.query().findOne({ id, userId })
      if (!passkey) throw new NotFound('Passkey not found')

      // Revoke at Rhyza first and let a failure abort the removal: a passkey
      // that is gone here but still valid there could still approve payments.
      // The user can retry, and revoking is idempotent. Inactive addresses
      // are included: reactivating one only adds passkeys, it never removes
      // one revoked meanwhile.
      const walletAddressIds = await this.listWalletAddressIds(userId, {
        includeInactive: true
      })
      await Promise.all(
        walletAddressIds.map((walletAddressId) =>
          this.revokeAtRhyza(walletAddressId, passkey)
        )
      )
      await passkey.$query().delete()
    })
  }

  /**
   * Pushes all of a user's passkeys to one wallet address. Called when a
   * wallet address is created or reactivated. Registering is idempotent.
   *
   * Runs under the same per-user lock as registration and removal, so it
   * never pushes a passkey that a concurrent removal has already revoked.
   */
  async syncToWalletAddress(
    userId: string,
    walletAddressId: string
  ): Promise<void> {
    await this.withUserLock(userId, async () => {
      const passkeys = await Passkey.query().where({ userId })
      await Promise.all(
        passkeys.map((p) => this.pushToRhyza(walletAddressId, p))
      )
    })
  }

  private challengeKey(userId: string, challenge: string): string {
    return `${userId}:${challenge}`
  }

  /**
   * Returns the challenge the response answers if this user was issued it and
   * it is unused, and marks it used. Deleting the key is atomic in Redis, so
   * of concurrent requests with one challenge only one gets it.
   */
  private async consumeChallenge(
    userId: string,
    response: RegistrationResponseJSON
  ): Promise<string | undefined> {
    let challenge: unknown
    try {
      challenge = JSON.parse(
        Buffer.from(response.response.clientDataJSON, 'base64url').toString(
          'utf8'
        )
      ).challenge
    } catch {
      return undefined
    }
    if (typeof challenge !== 'string' || !challenge) return undefined

    const deleted = await this.challenges.delete(
      this.challengeKey(userId, challenge)
    )
    return deleted === 1 ? challenge : undefined
  }

  /**
   * Serializes a user's passkey registrations, removals and wallet address
   * syncs across backend instances.
   */
  private async withUserLock<T>(
    userId: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const token = randomUUID()
    const deadline = Date.now() + LOCK_WAIT_MS
    while (
      !(await this.locks.setIfNotExists(
        userId,
        { token },
        {
          expiry: LOCK_TTL_S
        }
      ))
    ) {
      if (Date.now() >= deadline) {
        throw new Conflict('Your passkeys are being updated. Please try again.')
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS))
    }

    try {
      return await fn()
    } finally {
      // Release only our own lock: after the TTL another caller may hold it.
      if ((await this.locks.get(userId))?.token === token) {
        await this.locks.delete(userId)
      }
    }
  }

  private async listWalletAddressIds(
    userId: string,
    { includeInactive = false }: { includeInactive?: boolean } = {}
  ): Promise<string[]> {
    const query = WalletAddress.query()
      .joinRelated('account')
      .where('account.userId', userId)
    if (!includeInactive) query.where('walletAddresses.active', true)
    const walletAddresses = await query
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
      .catch(async (e) => {
        if (!(e instanceof Conflict)) throw e
        // Rhyza also answers 409 for a credential it holds as revoked. Only
        // an active registration of this key is the state we want.
        if (!(await this.isActiveAtRhyza(walletAddressId, passkey))) throw e
      })
  }

  private async isActiveAtRhyza(
    walletAddressId: string,
    passkey: Passkey
  ): Promise<boolean> {
    const registered =
      await this.rhyzaAdminClient.listWalletAddressPasskeys(walletAddressId)
    return registered.some(
      (p) =>
        p.credentialId === passkey.credentialId &&
        p.publicKey === passkey.publicKey &&
        !p.revoked
    )
  }

  private async revokeAtRhyza(
    walletAddressId: string,
    passkey: Passkey
  ): Promise<void> {
    await this.rhyzaAdminClient
      .revokeWalletAddressPasskey(walletAddressId, passkey.credentialId)
      .catch((e) => {
        // Unknown to Rhyza (404) or already revoked there (409): either way
        // it no longer accepts the passkey, which is the state we want.
        if (!(e instanceof NotFound) && !(e instanceof Conflict)) throw e
      })
  }

  async findByCredentialId(credentialId: string): Promise<Passkey | undefined> {
    return Passkey.query().findOne({ credentialId })
  }

  async updateCounter(id: string, counter: number): Promise<void> {
    await Passkey.query().patch({ counter }).where({ id })
  }
}
