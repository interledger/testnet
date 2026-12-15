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

  const response = {
    id: 'cred-1',
    rawId: 'cred-1',
    type: 'public-key',
    response: { clientDataJSON: 'x', attestationObject: 'y' },
    clientExtensionResults: {}
  } as never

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

  it('rejects verification without a stored challenge', async () => {
    await expect(
      service.verifyRegistration({ userId, nickname: 'My key', response })
    ).rejects.toBeInstanceOf(BadRequest)
  })

  it('rejects a response that fails verification', async () => {
    verifyMock.mockRejectedValue(new Error('bad'))
    await expect(
      service.verifyRegistration({
        userId,
        nickname: 'My key',
        response,
        expectedChallenge: 'abc'
      })
    ).rejects.toBeInstanceOf(BadRequest)
  })

  it('stores credential id, public key and counter', async () => {
    verifyMock.mockResolvedValue(verified())
    const passkey = await service.verifyRegistration({
      userId,
      nickname: 'My key',
      response,
      expectedChallenge: 'abc'
    })

    expect(passkey).toMatchObject({
      credentialId: 'cred-1',
      publicKey: Buffer.from([1, 2, 3]).toString('base64url'),
      counter: 0,
      userId
    })
    expect(verifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: 'abc',
        expectedRPID: getWebAuthnConfig(env).rpId
      })
    )
  })

  it('rejects duplicate credentials', async () => {
    verifyMock.mockResolvedValue(verified())
    const args = {
      userId,
      nickname: 'My key',
      response,
      expectedChallenge: 'abc'
    }
    await service.verifyRegistration(args)
    await expect(service.verifyRegistration(args)).rejects.toBeInstanceOf(
      BadRequest
    )
  })

  describe('Rhyza sync', () => {
    const registerMock = jest.fn()
    const revokeMock = jest.fn()
    let walletAddressId: string

    beforeEach(async () => {
      registerMock.mockResolvedValue(undefined)
      revokeMock.mockResolvedValue(undefined)
      Reflect.set(service, 'rhyzaAdminClient', {
        registerWalletAddressPasskey: registerMock,
        revokeWalletAddressPasskey: revokeMock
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
    })

    const register = () =>
      service.verifyRegistration({
        userId,
        nickname: 'My key',
        response,
        expectedChallenge: 'abc'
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

      await expect(register()).rejects.toThrow('rhyza down')
      expect(await Passkey.query()).toHaveLength(0)
      expect(revokeMock).toHaveBeenCalledWith(walletAddressId, 'cred-1')
    })

    it('keeps a failed passkey listed if it cannot be revoked', async () => {
      verifyMock.mockResolvedValue(verified())
      registerMock.mockRejectedValue(new Error('rhyza down'))
      revokeMock.mockRejectedValue(new Error('rhyza down'))

      await expect(register()).rejects.toThrow('rhyza down')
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

    it('treats an unknown passkey at Rhyza as revoked', async () => {
      verifyMock.mockResolvedValue(verified())
      const passkey = await register()
      revokeMock.mockRejectedValue(new NotFound())

      await service.remove(userId, passkey.id)
      expect(await Passkey.query()).toHaveLength(0)
    })

    it('treats a passkey Rhyza already has as synced', async () => {
      verifyMock.mockResolvedValue(verified())
      await register()
      registerMock.mockRejectedValue(new Conflict('exists'))

      await expect(
        service.syncToWalletAddress(userId, walletAddressId)
      ).resolves.toBeUndefined()
      expect(revokeMock).not.toHaveBeenCalled()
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
      response,
      expectedChallenge: 'abc'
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
