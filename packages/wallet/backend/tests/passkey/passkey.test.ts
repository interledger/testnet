import { AwilixContainer } from 'awilix'
import { Knex } from 'knex'
import { truncateTables } from '@shared/backend/tests'
import { BadRequest, Conflict, NotFound } from '@shared/backend'
import * as webauthn from '@simplewebauthn/server'
import { Cradle, createContainer } from '@/createContainer'
import { env } from '@/config/env'
import { createApp, TestApp } from '@/tests/app'
import { PasskeyService } from '@/passkey/service'
import { Passkey } from '@/passkey/model'
import { getWebAuthnConfig } from '@/passkey/config'
import { Account } from '@/account/model'
import { WalletAddress } from '@/walletAddress/model'
import { PASSKEY_NOT_STORED } from '@wallet/shared'
import { createUser } from '../helpers'
import { mockLogInRequest } from '../mocks'

jest.mock('@simplewebauthn/server', () => ({
  ...jest.requireActual('@simplewebauthn/server'),
  verifyRegistrationResponse: jest.fn()
}))

const verifyMock = webauthn.verifyRegistrationResponse as jest.Mock

describe('PasskeyService', () => {
  let bindings: AwilixContainer<Cradle>
  let appContainer: TestApp
  let knex: Knex
  let service: PasskeyService
  let userId: string
  let otherUserId: string

  const responseFor = (challenge: string) =>
    ({
      id: 'cred-1',
      rawId: 'cred-1',
      type: 'public-key',
      response: {
        clientDataJSON: Buffer.from(
          JSON.stringify({ type: 'webauthn.create', challenge })
        ).toString('base64url'),
        attestationObject: 'y'
      },
      clientExtensionResults: {}
    }) as never

  const challenged = async (forUserId = userId) =>
    responseFor(
      (await service.generateRegistrationOptions(forUserId)).challenge
    )

  const notStored = expect.objectContaining({
    errors: { credential: PASSKEY_NOT_STORED }
  })

  const verified = (id = 'cred-1') => ({
    verified: true,
    registrationInfo: {
      credential: {
        id,
        publicKey: new Uint8Array([1, 2, 3]),
        counter: 0,
        transports: ['internal']
      }
    }
  })

  beforeAll(async () => {
    bindings = await createContainer(env)
    appContainer = await createApp(bindings)
    knex = appContainer.knex
    service = bindings.resolve('passkeyService')
  })

  beforeEach(async () => {
    const args = mockLogInRequest().body
    userId = (await createUser({ ...args, isEmailVerified: true })).id
    otherUserId = (
      await createUser({
        ...args,
        email: 'other@example.com',
        isEmailVerified: true
      })
    ).id
  })

  afterEach(async () => {
    await truncateTables(knex)
    jest.resetAllMocks()
  })

  afterAll(async () => {
    await appContainer.stop()
    await knex.destroy()
  })

  it('derives the RP ID from the frontend host and requires user verification + resident key', async () => {
    const config = getWebAuthnConfig(env)
    const options = await service.generateRegistrationOptions(userId)

    expect(options.rp.id).toBe(config.rpId)
    expect(options.authenticatorSelection).toMatchObject({
      residentKey: 'required',
      userVerification: 'required'
    })
  })

  it('rejects a challenge that was never issued', async () => {
    const error = await service
      .verifyRegistration({
        userId,
        nickname: 'My key',
        response: responseFor('unknown')
      })
      .catch((e) => e)
    expect(error).toMatchObject({ statusCode: 400 })
    expect(error).toEqual(notStored)
    expect(verifyMock).not.toHaveBeenCalled()
  })

  it('rejects a challenge issued to another user', async () => {
    const response = await challenged(otherUserId)
    await expect(
      service.verifyRegistration({ userId, nickname: 'My key', response })
    ).rejects.toEqual(notStored)
    expect(verifyMock).not.toHaveBeenCalled()
  })

  it('accepts a challenge only once, even if the first attempt fails', async () => {
    verifyMock.mockRejectedValue(new Error('bad'))
    const response = await challenged()
    const args = { userId, nickname: 'My key', response }

    await expect(service.verifyRegistration(args)).rejects.toEqual(notStored)
    verifyMock.mockResolvedValue(verified())
    await expect(service.verifyRegistration(args)).rejects.toEqual(notStored)
    expect(verifyMock).toHaveBeenCalledTimes(1)
  })

  it('accepts a challenge once under concurrent requests', async () => {
    verifyMock.mockResolvedValue(verified())
    const response = await challenged()
    const args = { userId, nickname: 'My key', response }

    const results = await Promise.allSettled([
      service.verifyRegistration(args),
      service.verifyRegistration(args),
      service.verifyRegistration(args)
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(verifyMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a response that fails verification', async () => {
    verifyMock.mockRejectedValue(new Error('bad'))
    await expect(
      service.verifyRegistration({
        userId,
        nickname: 'My key',
        response: await challenged()
      })
    ).rejects.toEqual(notStored)
  })

  it('stores credential id, public key and counter', async () => {
    verifyMock.mockResolvedValue(verified())
    const { challenge } = await service.generateRegistrationOptions(userId)
    const passkey = await service.verifyRegistration({
      userId,
      nickname: 'My key',
      response: responseFor(challenge)
    })

    expect(passkey).toMatchObject({
      credentialId: 'cred-1',
      publicKey: Buffer.from([1, 2, 3]).toString('base64url'),
      counter: 0,
      userId
    })
    expect(verifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: challenge,
        expectedRPID: getWebAuthnConfig(env).rpId
      })
    )
  })

  it('rejects duplicate credentials without marking them discardable', async () => {
    verifyMock.mockResolvedValue(verified())
    await service.verifyRegistration({
      userId,
      nickname: 'My key',
      response: await challenged()
    })
    const error = await service
      .verifyRegistration({
        userId,
        nickname: 'My key',
        response: await challenged()
      })
      .catch((e) => e)
    expect(error).toBeInstanceOf(BadRequest)
    expect(error.errors).toBeUndefined()
  })

  describe('Rhyza sync', () => {
    const registerMock = jest.fn()
    const revokeMock = jest.fn()
    const listMock = jest.fn()
    let walletAddressId: string
    let accountId: string

    const addWalletAddress = async (name: string, active = true) =>
      (
        await WalletAddress.query().insert({
          url: `https://ilp.example.com/${name}`,
          publicName: name,
          accountId,
          active
        })
      ).id

    beforeEach(async () => {
      registerMock.mockResolvedValue(undefined)
      revokeMock.mockResolvedValue(undefined)
      listMock.mockResolvedValue([])
      Reflect.set(service, 'rhyzaAdminClient', {
        registerWalletAddressPasskey: registerMock,
        revokeWalletAddressPasskey: revokeMock,
        listWalletAddressPasskeys: listMock
      })
      const account = await Account.query().insert({
        name: 'Main',
        userId,
        assetCode: 'USD',
        assetScale: 2,
        gateHubWalletId: 'mocked'
      })
      const walletAddress = await WalletAddress.query().insert({
        url: 'https://ilp.example.com/alice',
        publicName: 'Alice',
        accountId: account.id
      })
      walletAddressId = walletAddress.id
      accountId = account.id
    })

    const register = async () =>
      service.verifyRegistration({
        userId,
        nickname: 'My key',
        response: await challenged()
      })

    it('pushes a new passkey to every wallet address of the user', async () => {
      verifyMock.mockResolvedValue(verified())
      await register()

      expect(registerMock).toHaveBeenCalledTimes(1)
      expect(registerMock).toHaveBeenCalledWith(walletAddressId, {
        credentialId: 'cred-1',
        publicKey: Buffer.from([1, 2, 3]).toString('base64url'),
        rpId: getWebAuthnConfig(env).rpId,
        transports: ['internal']
      })
    })

    it('does not keep the passkey if the push fails', async () => {
      verifyMock.mockResolvedValue(verified())
      registerMock.mockRejectedValue(new Error('rhyza down'))

      const error = await register().catch((e) => e)
      expect(error).toEqual(notStored)
      expect(await Passkey.query()).toHaveLength(0)
      expect(revokeMock).toHaveBeenCalledWith(walletAddressId, 'cred-1')
    })

    it('waits for every push to settle before revoking', async () => {
      verifyMock.mockResolvedValue(verified())
      const slowId = await addWalletAddress('slow')
      let slowPushSettled = false
      registerMock.mockImplementation(async (id: string) => {
        if (id !== slowId) throw new Error('rhyza down')
        await new Promise((resolve) => setTimeout(resolve, 50))
        slowPushSettled = true
      })
      const settledAtRevoke: boolean[] = []
      revokeMock.mockImplementation(async () => {
        settledAtRevoke.push(slowPushSettled)
      })

      await expect(register()).rejects.toEqual(notStored)
      expect(settledAtRevoke).toEqual([true, true])
    })

    it('keeps a failed passkey listed if it cannot be revoked', async () => {
      verifyMock.mockResolvedValue(verified())
      registerMock.mockRejectedValue(new Error('rhyza down'))
      revokeMock.mockRejectedValue(new Error('rhyza down'))

      const error = await register().catch((e) => e)
      expect(error.message).toBe('rhyza down')
      // It may still be registered: the device must keep it.
      expect(error.errors).toBeUndefined()
      expect(await Passkey.query()).toHaveLength(1)
    })

    it('revokes at Rhyza before removing', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()

      await service.remove(userId, passkey.id)
      expect(revokeMock).toHaveBeenCalledWith(walletAddressId, 'cred-1')
      expect(await Passkey.query()).toHaveLength(0)
    })

    it('keeps the passkey if the revoke fails', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()
      revokeMock.mockRejectedValue(new Error('rhyza down'))

      await expect(service.remove(userId, passkey.id)).rejects.toThrow(
        'rhyza down'
      )
      expect(await Passkey.query()).toHaveLength(1)
    })

    it('revokes on inactive wallet addresses too', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()
      const inactiveId = await addWalletAddress('old', false)

      await service.remove(userId, passkey.id)
      expect(revokeMock).toHaveBeenCalledWith(inactiveId, 'cred-1')
      expect(await Passkey.query()).toHaveLength(0)
    })

    it('treats a passkey already revoked at Rhyza as revoked', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()
      revokeMock.mockRejectedValue(new Conflict('already revoked'))

      await service.remove(userId, passkey.id)
      expect(await Passkey.query()).toHaveLength(0)
    })

    it('does not sync a passkey that a concurrent removal revokes', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()
      registerMock.mockClear()

      let releaseRevoke!: () => void
      const revokeStarted = new Promise<void>((started) =>
        revokeMock.mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              releaseRevoke = resolve
              started()
            })
        )
      )

      const removal = service.remove(userId, passkey.id)
      await revokeStarted
      // A wallet address created while the removal is in flight.
      const newId = await addWalletAddress('new')
      const sync = service.syncToWalletAddress(userId, newId)
      await new Promise((resolve) => setTimeout(resolve, 50))
      releaseRevoke()

      await Promise.all([removal, sync])
      expect(registerMock).not.toHaveBeenCalled()
      expect(await Passkey.query()).toHaveLength(0)
    })

    it('treats an unknown passkey at Rhyza as revoked', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()
      revokeMock.mockRejectedValue(new NotFound())

      await service.remove(userId, passkey.id)
      expect(await Passkey.query()).toHaveLength(0)
    })

    it('treats a passkey Rhyza already has as synced', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()
      registerMock.mockRejectedValue(new Conflict('exists'))
      listMock.mockResolvedValue([
        {
          credentialId: passkey.credentialId,
          publicKey: passkey.publicKey,
          rpId: getWebAuthnConfig(env).rpId,
          revoked: false
        }
      ])

      await expect(
        service.syncToWalletAddress(userId, walletAddressId)
      ).resolves.toBeUndefined()
      expect(listMock).toHaveBeenCalledWith(walletAddressId)
      expect(revokeMock).not.toHaveBeenCalled()
    })

    it('does not treat a passkey Rhyza holds as revoked as synced', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()
      registerMock.mockRejectedValue(new Conflict('exists'))
      listMock.mockResolvedValue([
        {
          credentialId: passkey.credentialId,
          publicKey: passkey.publicKey,
          rpId: getWebAuthnConfig(env).rpId,
          revoked: true
        }
      ])

      await expect(
        service.syncToWalletAddress(userId, walletAddressId)
      ).rejects.toBeInstanceOf(Conflict)
    })

    it('syncs existing passkeys to a new wallet address', async () => {
      verifyMock.mockResolvedValue(verified())
      await register()
      registerMock.mockClear()

      await service.syncToWalletAddress(userId, 'new-wallet-address')
      expect(registerMock).toHaveBeenCalledWith(
        'new-wallet-address',
        expect.objectContaining({ credentialId: 'cred-1' })
      )
    })
  })

  it('lists and removes passkeys scoped to the user', async () => {
    verifyMock.mockResolvedValue(verified())
    const passkey = await service.verifyRegistration({
      userId,
      nickname: 'My key',
      response: await challenged()
    })

    expect(await service.list(otherUserId)).toHaveLength(0)
    await expect(
      service.remove(otherUserId, passkey.id)
    ).rejects.toBeInstanceOf(NotFound)

    expect(await service.list(userId)).toHaveLength(1)
    await service.remove(userId, passkey.id)
    expect(await Passkey.query()).toHaveLength(0)
  })
})
