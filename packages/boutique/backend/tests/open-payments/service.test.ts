import { createContainer, type Cradle } from '@/container'
import { env } from '@/config/env'
import { createApp, TestApp } from '@/tests/app'
import { AwilixContainer } from 'awilix'
import { AuthenticatedClient } from '@interledger/open-payments'
import { GrantContinuationError, OpenPayments } from '@/open-payments/service'
import { TokenCache } from '@/cache/token'
import { OneClickCache } from '@/cache/one-click'
import { generateLogger } from '@/config/logger'
import { IOrderService } from '@/order/service'
import { Order } from '@/order/model'
import { Payment } from '@/payment/model'
import { SpcAssertion, SpcPaymentParameters } from '@/open-payments/spc'
import { truncateTables } from '@shared/backend/tests'
import { createProducts } from '../helpers'
import { mockProduct } from '../mocks'

const customerWalletAddress = {
  id: 'https://ilp.example.com/alice',
  authServer: 'https://auth.example.com',
  resourceServer: 'https://ilp.example.com',
  assetCode: 'USD',
  assetScale: 2,
  publicName: 'Alice'
}

const spcParameters: SpcPaymentParameters = {
  challenge: 'dGhpcy1pcy1hLXJhbmRvbS1jaGFsbGVuZ2U',
  rpId: 'wallet.example.com',
  credentialIds: ['AbCdEfGhIjKlMnOpQrStUv'],
  instrument: {
    displayName: "Alice's Wallet Account",
    icon: 'https://wallet.example.com/icon.png'
  },
  payeeName: 'Test Boutique',
  payeeOrigin: 'https://boutique.test',
  total: { currency: 'USD', value: '10.00' }
}

const assertion: SpcAssertion = {
  id: 'AbCdEfGhIjKlMnOpQrStUv',
  type: 'public-key',
  response: {
    clientDataJSON: 'eyJ0eXBlIjoicGF5bWVudC5nZXQifQ',
    authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4',
    signature: 'MEUCIQDx'
  }
}

const finishedGrant = {
  access_token: {
    value: 'op-access-token',
    manage: 'https://auth.example.com/token/123',
    access: []
  },
  continue: {
    access_token: { value: 'continue-token' },
    uri: 'https://auth.example.com/continue/123'
  }
}

function createMockClient() {
  return {
    walletAddress: {
      get: jest.fn().mockImplementation(async ({ url }: { url: string }) => ({
        ...customerWalletAddress,
        id: url
      }))
    },
    grant: {
      request: jest.fn(),
      continue: jest.fn().mockResolvedValue(finishedGrant)
    },
    incomingPayment: {
      create: jest.fn().mockResolvedValue({
        id: 'https://ilp.example.com/incoming-payments/1'
      })
    },
    quote: {
      create: jest.fn().mockResolvedValue({
        id: 'https://ilp.example.com/quotes/1',
        debitAmount: { value: '1000', assetCode: 'USD', assetScale: 2 }
      })
    },
    outgoingPayment: {
      create: jest.fn().mockResolvedValue({ id: 'outgoing-payment' })
    }
  }
}

describe('OpenPayments service (SPC)', (): void => {
  let container: AwilixContainer<Cradle>
  let app: TestApp
  let orderService: IOrderService
  let opClient: ReturnType<typeof createMockClient>
  let openPayments: OpenPayments

  beforeAll(async (): Promise<void> => {
    container = await createContainer(env)
    app = await createApp(container)
    orderService = container.resolve('orderService')
  })

  beforeEach((): void => {
    opClient = createMockClient()
    openPayments = new OpenPayments(
      env,
      generateLogger(env),
      opClient as unknown as AuthenticatedClient,
      {
        get: jest.fn().mockResolvedValue('shop-token')
      } as unknown as TokenCache,
      {} as OneClickCache
    )
  })

  afterEach(async (): Promise<void> => {
    await truncateTables(app.knex)
  })

  afterAll(async (): Promise<void> => {
    await app.stop()
    await app.knex.destroy()
  })

  async function createOrder(): Promise<Order> {
    const product = mockProduct()
    await createProducts([product])
    return await Order.transaction(async (trx) => {
      const order = await orderService.create(
        { orderItems: [{ productId: product.id, quantity: 1 }] },
        trx
      )
      return await order.calculateTotalAmount(trx)
    })
  }

  function mockPendingGrant(spc?: SpcPaymentParameters) {
    opClient.grant.request.mockImplementation(
      async (_: unknown, args: { interact?: unknown }) =>
        args.interact
          ? {
              interact: {
                // An AS that offers SPC does not return a redirect.
                ...(spc
                  ? { spc }
                  : { redirect: 'https://auth.example.com/interact/123' }),
                finish: 'interact-nonce'
              },
              continue: {
                access_token: { value: 'continue-token' },
                uri: 'https://auth.example.com/continue/123',
                wait: 5
              }
            }
          : { access_token: { value: 'quote-token', manage: '', access: [] } }
    )
  }

  function interactiveGrantRequest() {
    const call = opClient.grant.request.mock.calls.find(
      ([, args]) => args.interact
    )
    expect(call).toBeDefined()
    return call![1]
  }

  describe('preparePayment', (): void => {
    it('requests only the redirect interaction by default', async (): Promise<void> => {
      mockPendingGrant()
      const order = await createOrder()

      const grant = await openPayments.preparePayment({
        order,
        walletAddressUrl: customerWalletAddress.id
      })

      expect(interactiveGrantRequest().interact).toEqual({
        start: ['redirect'],
        finish: expect.objectContaining({ method: 'redirect' })
      })
      expect(grant.interact.spc).toBeUndefined()
      expect(interactiveGrantRequest().access_token.access[0].actions).toEqual([
        'create',
        'read',
        'list'
      ])
    })

    it('requests SPC with a redirect fallback and returns the SPC parameters', async (): Promise<void> => {
      mockPendingGrant(spcParameters)
      const order = await createOrder()

      const grant = await openPayments.preparePayment({
        order,
        walletAddressUrl: customerWalletAddress.id,
        interaction: 'spc'
      })

      expect(interactiveGrantRequest().interact).toEqual({
        start: ['spc', 'redirect'],
        finish: expect.objectContaining({
          method: 'redirect',
          uri: `${env.FRONTEND_URL}/checkout/confirmation?orderId=${order.id}`
        }),
        spc: { origin: new URL(env.FRONTEND_URL).origin }
      })
      expect(grant.interact.spc).toEqual(spcParameters)
      expect(interactiveGrantRequest().access_token.access[0].actions).toEqual([
        'create',
        'read'
      ])

      const payment = await Payment.query().findOne({ orderId: order.id })
      expect(grant.interact.redirect).toBeUndefined()
      expect(payment).toMatchObject({
        interactUrl: '',
        interactNonce: 'interact-nonce',
        continueToken: 'continue-token'
      })
    })
  })

  describe('continueGrant', (): void => {
    const url = 'https://auth.example.com/continue/123'

    it('continues with the SPC assertion instead of an interact_ref', async (): Promise<void> => {
      await expect(
        openPayments.continueGrant({ accessToken: 't', url, spc: assertion })
      ).resolves.toEqual({
        accessToken: 'op-access-token',
        manageUrl: 'https://auth.example.com/token/123'
      })
      expect(opClient.grant.continue).toHaveBeenCalledWith(
        { accessToken: 't', url },
        { spc: assertion }
      )
    })

    it('continues with interact_ref for the redirect interaction', async (): Promise<void> => {
      await openPayments.continueGrant({
        accessToken: 't',
        url,
        interactRef: 'ref'
      })
      expect(opClient.grant.continue).toHaveBeenCalledWith(
        { accessToken: 't', url },
        { interact_ref: 'ref' }
      )
    })

    it('throws without an interact_ref or SPC assertion', async (): Promise<void> => {
      await expect(
        openPayments.continueGrant({ accessToken: 't', url })
      ).rejects.toThrow()
      expect(opClient.grant.continue).not.toHaveBeenCalled()
    })

    it('throws if the AS rejects the assertion', async (): Promise<void> => {
      opClient.grant.continue.mockRejectedValueOnce({
        status: 400,
        code: 'invalid_interaction',
        description: 'Invalid signature'
      })
      await expect(
        openPayments.continueGrant({ accessToken: 't', url, spc: assertion })
      ).rejects.toThrow()
    })
  })

  describe('createOutgoingPaymentWithSpc', (): void => {
    const order = {
      id: 'order-id',
      payments: {
        continueToken: 'continue-token',
        continueUri: 'https://auth.example.com/continue/123',
        walletAddress: customerWalletAddress.id,
        quoteId: 'https://ilp.example.com/quotes/1'
      }
    } as unknown as Order

    it('creates the outgoing payment with the token from the SPC continuation', async (): Promise<void> => {
      await openPayments.createOutgoingPaymentWithSpc(order, assertion)

      expect(opClient.grant.continue).toHaveBeenCalledWith(
        {
          accessToken: 'continue-token',
          url: 'https://auth.example.com/continue/123'
        },
        { spc: assertion }
      )
      expect(opClient.outgoingPayment.create).toHaveBeenCalledWith(
        {
          url: customerWalletAddress.resourceServer,
          accessToken: 'op-access-token'
        },
        expect.objectContaining({
          walletAddress: customerWalletAddress.id,
          quoteId: 'https://ilp.example.com/quotes/1'
        })
      )
    })

    it('does not create an outgoing payment if the continuation fails', async (): Promise<void> => {
      opClient.grant.continue.mockRejectedValueOnce(new Error('rejected'))
      await expect(
        openPayments.createOutgoingPaymentWithSpc(order, assertion)
      ).rejects.toBeInstanceOf(GrantContinuationError)
      expect(opClient.outgoingPayment.create).not.toHaveBeenCalled()
    })

    it('does not report a continuation error if creating the outgoing payment fails', async (): Promise<void> => {
      opClient.outgoingPayment.create.mockRejectedValueOnce(
        new Error('timeout')
      )
      const result = openPayments.createOutgoingPaymentWithSpc(order, assertion)
      await expect(result).rejects.toThrow()
      await expect(result).rejects.not.toBeInstanceOf(GrantContinuationError)
    })
  })
})
