import { Logger } from 'winston'
import { generateKeyPairSync } from 'crypto'
import { BadRequest } from '@shared/backend'
import { envSchema } from '@/config/env'
import {
  createOpenPaymentsClient,
  OpenPaymentsClient
} from '@/openPayments/client'
import { env } from '@/config/env'

const walletAddress = {
  id: 'https://remote.test/pay/dsusd',
  publicName: 'Bob',
  assetCode: 'USD',
  assetScale: 9,
  authServer: 'https://remote.test/auth',
  resourceServer: 'https://remote.test/op'
}
const paymentUrl =
  'https://remote.test/op/incoming-payments/5b1a3c7e-2f4d-4e6a-8b9c-0d1e2f3a4b5c'
const expiresAt = new Date('2026-12-17T12:00:00.000Z')

describe('Open Payments client', () => {
  const logger = { error: jest.fn() }
  const remote = {
    walletAddress: { get: jest.fn() },
    grant: { request: jest.fn() },
    incomingPayment: { create: jest.fn() }
  }
  const client = new OpenPaymentsClient(
    async () => remote,
    logger as unknown as Logger
  )

  beforeEach(() => {
    remote.walletAddress.get.mockResolvedValue(walletAddress)
    remote.grant.request.mockResolvedValue({ access_token: { value: 'token' } })
    remote.incomingPayment.create.mockResolvedValue({ id: paymentUrl })
  })

  it('creates an incoming payment with a non-interactive grant', async () => {
    const result = await client.createIncomingPayment({
      walletAddress,
      incomingAmount: 300_000_000n,
      expiresAt,
      description: 'Lunch'
    })

    expect(result).toBe(paymentUrl)
    expect(remote.grant.request).toHaveBeenCalledWith(
      { url: walletAddress.authServer },
      {
        access_token: {
          access: [{ type: 'incoming-payment', actions: ['create'] }]
        }
      }
    )
    expect(remote.incomingPayment.create).toHaveBeenCalledWith(
      { url: walletAddress.resourceServer, accessToken: 'token' },
      {
        walletAddress: walletAddress.id,
        incomingAmount: {
          value: '300000000',
          assetCode: 'USD',
          assetScale: 9
        },
        expiresAt: expiresAt.toISOString(),
        metadata: { description: 'Lunch' }
      }
    )
  })

  it('leaves the amount and metadata out when there are none', async () => {
    await client.createIncomingPayment({ walletAddress, expiresAt })

    expect(remote.incomingPayment.create).toHaveBeenCalledWith(
      expect.anything(),
      { walletAddress: walletAddress.id, expiresAt: expiresAt.toISOString() }
    )
  })

  it('refuses a grant that needs interaction', async () => {
    remote.grant.request.mockResolvedValue({ interact: {}, continue: {} })

    await expect(
      client.createIncomingPayment({ walletAddress, expiresAt })
    ).rejects.toBeInstanceOf(BadRequest)
    expect(remote.incomingPayment.create).not.toHaveBeenCalled()
  })

  it('reports a remote failure as a bad request, and logs why', async () => {
    remote.walletAddress.get.mockRejectedValue(
      Object.assign(new Error('Error making request'), { description: '404' })
    )

    await expect(client.getWalletAddress(walletAddress.id)).rejects.toThrow(
      'Could not read the receiver wallet address'
    )
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('404'))
  })

  it.each(['http://remote.test/bob', 'not a url'])(
    'reads only https wallet addresses (%s)',
    async (url) => {
      await expect(client.getWalletAddress(url)).rejects.toBeInstanceOf(
        BadRequest
      )
      expect(remote.walletAddress.get).not.toHaveBeenCalled()
    }
  )
})

describe('Open Payments client settings', () => {
  const settings = {
    OPEN_PAYMENTS_CLIENT_PRIVATE_KEY: generateKeyPairSync('ed25519')
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString(),
    OPEN_PAYMENTS_CLIENT_KEY_ID: 'key-1',
    OPEN_PAYMENTS_CLIENT_WALLET_ADDRESS_URL: 'https://wallet.test/fsp'
  }
  const logger = { child: () => ({}) } as unknown as Logger

  it('is off without settings', () => {
    expect(createOpenPaymentsClient(env, logger).isConfigured).toBe(false)
  })

  it('is on with all of them', () => {
    expect(
      createOpenPaymentsClient({ ...env, ...settings }, logger).isConfigured
    ).toBe(true)
  })

  it('refuses only some of them', () => {
    const some = { ...settings, OPEN_PAYMENTS_CLIENT_KEY_ID: '' }

    const result = envSchema.safeParse({ ...process.env, ...some })

    expect(result.error?.issues.map(({ path }) => path[0])).toEqual([
      'OPEN_PAYMENTS_CLIENT_KEY_ID'
    ])
  })
})
