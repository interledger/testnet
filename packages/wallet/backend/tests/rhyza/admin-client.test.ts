import { BadRequest, Conflict, NotFound } from '@shared/backend'
import { HttpClient } from '@/rhyza/http-client'
import {
  RhyzaAdminClient,
  ListGrantsResponse,
  ListPaymentsResponse
} from '@/rhyza/admin-client'
import { lastRequest, mockAdapter, mockLogger, respond } from './helpers'

describe('RhyzaAdminClient', () => {
  let adapter: ReturnType<typeof mockAdapter>['adapter']
  let restore: () => void
  let client: RhyzaAdminClient

  beforeEach(() => {
    ;({ adapter, restore } = mockAdapter())
    client = new RhyzaAdminClient(
      new HttpClient({ baseUrl: 'http://admin.test' }, mockLogger())
    )
  })

  afterEach(() => {
    restore()
  })

  describe('createAsset', () => {
    it('POSTs code and scale to /assets', async () => {
      adapter.mockImplementationOnce(respond(201, { code: 'USD' }))

      await client.createAsset('USD', 2)

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe('http://admin.test/assets')
      expect(request.body).toEqual({ code: 'USD', scale: 2 })
      expect(request.headers).not.toHaveProperty('x-idp-secret')
    })

    it('returns the created Asset on 201', async () => {
      adapter.mockImplementationOnce(respond(201, { code: 'USD' }))

      await expect(client.createAsset('USD', 2)).resolves.toEqual({
        code: 'USD',
        scale: 2
      })
    })

    it('raises Conflict on 409', async () => {
      adapter.mockImplementationOnce(
        respond(409, {
          error: '13 INTERNAL: Asset with code: USD already exists'
        })
      )

      await expect(client.createAsset('USD', 2)).rejects.toBeInstanceOf(
        Conflict
      )
    })
  })

  describe('listAssets', () => {
    it('GETs returns Asset list', async () => {
      adapter.mockImplementationOnce(respond(200, { assets: [] }))

      await client.listAssets()

      const request = lastRequest(adapter)
      expect(request.method).toBe('GET')
      expect(request.url).toBe('http://admin.test/assets')
    })
    it('returns the Asset list', async () => {
      adapter.mockImplementationOnce(
        respond(200, {
          assets: [
            { code: 'USD', scale: 2 },
            { code: 'EUR', scale: 2 }
          ]
        })
      )
      await expect(client.listAssets()).resolves.toEqual([
        { code: 'USD', scale: 2 },
        { code: 'EUR', scale: 2 }
      ])
    })
  })

  describe('createWalletAddress', () => {
    const args = {
      pathName: 'alice',
      assetCode: 'USD',
      publicName: 'Alice',
      isActive: true
    }

    it('POSTs the address details to /wallet-addresses', async () => {
      adapter.mockImplementationOnce(
        respond(201, { id: 'wa-1', address: 'https://ilp.test/alice' })
      )

      await client.createWalletAddress(args)

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe('http://admin.test/wallet-addresses')
      expect(request.body).toEqual(args)
    })

    it('returns the Rhyza id and address on 201', async () => {
      adapter.mockImplementationOnce(
        respond(201, { id: 'wa-1', address: 'https://ilp.test/alice' })
      )

      await expect(client.createWalletAddress(args)).resolves.toEqual({
        id: 'wa-1',
        address: 'https://ilp.test/alice'
      })
    })

    it('raises Conflict on 409', async () => {
      adapter.mockImplementationOnce(
        respond(409, {
          error:
            '13 INTERNAL: Wallet Address with that domain and pathName alice already exists'
        })
      )

      await expect(client.createWalletAddress(args)).rejects.toBeInstanceOf(
        Conflict
      )
    })
  })

  describe('listWalletAddressPasskeys', () => {
    it('GETs the passkeys of a wallet address, revoked ones included', async () => {
      const passkeys = [
        {
          credentialId: 'cred-1',
          publicKey: 'pk',
          rpId: 'wallet.test',
          revoked: true,
          revokedAt: '2026-12-01T00:00:00.000Z'
        }
      ]
      adapter.mockImplementationOnce(respond(200, { passkeys }))

      await expect(client.listWalletAddressPasskeys('wa-1')).resolves.toEqual(
        passkeys
      )
      const request = lastRequest(adapter)
      expect(request.method).toBe('GET')
      expect(request.url).toBe(
        'http://admin.test/wallet-addresses/wa-1/passkeys'
      )
    })
  })

  describe('createPaymentIntent', () => {
    const args = {
      walletAddress: 'https://ilp.test/alice',
      incomingAmount: '1000',
      expiresAt: new Date().toISOString(),
      metadata: { description: 'Free Money!' }
    }

    it('POSTs the payment intent details to /payment-intents', async () => {
      adapter.mockImplementationOnce(
        respond(201, {
          id: 'pi-1',
          openPaymentsUrl: 'https://ilp.test/pi-1'
        })
      )

      await client.createPaymentIntent(args)

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe('http://admin.test/payment-intents')
      expect(request.body).toEqual(args)
    })

    it('returns the payment intent id and open payments URL on 201', async () => {
      adapter.mockImplementationOnce(
        respond(201, {
          id: 'pi-1',
          openPaymentsUrl: 'https://ilp.test/pi-1'
        })
      )

      await expect(client.createPaymentIntent(args)).resolves.toEqual({
        id: 'pi-1',
        openPaymentsUrl: 'https://ilp.test/pi-1'
      })
    })

    it('raises NotFound on 404', async () => {
      adapter.mockImplementationOnce(
        respond(404, {
          error: "Wallet address 'https://ilp.test/alice' not found"
        })
      )

      await expect(client.createPaymentIntent(args)).rejects.toBeInstanceOf(
        NotFound
      )
    })
  })

  describe('getPaymentIntentById', () => {
    const paymentIntent = {
      id: 'pi-1',
      createdAt: '2026-10-19T13:52:00.855Z',
      state: 'CREATED',
      destination: 'https://ilp.test/alice',
      walletAddress: 'https://ilp.test/alice',
      incomingAmount: { value: '1000', assetCode: 'USD', assetScale: 2 },
      receivedAmount: { value: '0', assetCode: 'USD', assetScale: 2 },
      expiresAt: '2026-10-20T13:52:00.855Z'
    }

    it('GETs the payment intent details from /payment-intents/:id', async () => {
      adapter.mockImplementationOnce(respond(200, paymentIntent))

      await client.getPaymentIntentById('pi-1')

      const request = lastRequest(adapter)
      expect(request.method).toBe('GET')
      expect(request.url).toBe('http://admin.test/payment-intents/pi-1')
    })

    it('returns the payment intent on 200', async () => {
      adapter.mockImplementationOnce(respond(200, paymentIntent))

      await expect(client.getPaymentIntentById('pi-1')).resolves.toEqual(
        paymentIntent
      )
    })

    it('raises NotFound on 404', async () => {
      adapter.mockImplementationOnce(
        respond(404, { error: "Payment intent 'pi-1' not found" })
      )

      await expect(client.getPaymentIntentById('pi-1')).rejects.toBeInstanceOf(
        NotFound
      )
    })
  })

  describe('listPayments', () => {
    it('GETs payments with the given query parameters and returns the pagination response', async () => {
      const response: ListPaymentsResponse = {
        result: [],
        pagination: {
          startCursor: 'start',
          endCursor: 'end',
          hasNextPage: false,
          hasPreviousPage: true
        }
      }
      adapter.mockImplementationOnce(respond(200, response))

      await expect(
        client.listPayments({
          paymentIntentId: 'intent id',
          first: 100,
          sortOrder: 'desc'
        })
      ).resolves.toEqual(response)

      const request = lastRequest(adapter)
      expect(request.method).toBe('GET')
      expect(request.url).toBe('http://admin.test/payments')
      expect(request.params).toEqual({
        paymentIntentId: 'intent id',
        first: 100,
        sortOrder: 'desc'
      })
    })
  })

  describe('listGrants', () => {
    it('GETs grants with the given query parameters and returns the pagination response', async () => {
      const response: ListGrantsResponse = {
        result: [],
        pagination: {
          startCursor: 'start',
          endCursor: 'end',
          hasNextPage: true,
          hasPreviousPage: false
        }
      }
      adapter.mockImplementationOnce(respond(200, response))

      await expect(
        client.listGrants({
          walletAddress: ['https://ilp.test/alice', 'https://ilp.test/bob'],
          state: 'ISSUED',
          cursor: 'end',
          first: 10,
          sortOrder: 'desc'
        })
      ).resolves.toEqual(response)

      const request = lastRequest(adapter)
      expect(request.method).toBe('GET')
      expect(request.url).toBe('http://admin.test/grants')
      expect(request.params).toEqual({
        walletAddress: ['https://ilp.test/alice', 'https://ilp.test/bob'],
        state: 'ISSUED',
        cursor: 'end',
        first: 10,
        sortOrder: 'desc'
      })
    })

    it('returns an empty page without a request when no wallet address is given', async () => {
      await expect(client.listGrants({ walletAddress: [] })).resolves.toEqual({
        result: [],
        pagination: { hasNextPage: false, hasPreviousPage: false }
      })
      expect(adapter).not.toHaveBeenCalled()
    })

    it('repeats the walletAddress parameter for each wallet address', async () => {
      adapter.mockImplementationOnce(
        respond(200, { result: [], pagination: {} })
      )

      await client.listGrants({
        walletAddress: ['https://ilp.test/alice', 'https://ilp.test/bob']
      })

      const url = new URL(lastRequest(adapter).uri)
      expect(url.searchParams.getAll('walletAddress')).toEqual([
        'https://ilp.test/alice',
        'https://ilp.test/bob'
      ])
    })
  })

  describe('getGrant', () => {
    it('GETs /grants/:id with the id encoded', async () => {
      const grant = {
        id: 'grant/1',
        createdAt: '2026-10-28T11:00:00.000Z',
        state: 'ISSUED'
      }
      adapter.mockImplementationOnce(respond(200, grant))

      await expect(client.getGrant('grant/1')).resolves.toEqual(grant)

      const request = lastRequest(adapter)
      expect(request.method).toBe('GET')
      expect(request.url).toBe('http://admin.test/grants/grant%2F1')
    })

    it('raises NotFound on 404', async () => {
      adapter.mockImplementationOnce(respond(404, { error: 'Grant not found' }))

      await expect(client.getGrant('grant-1')).rejects.toBeInstanceOf(NotFound)
    })
  })

  describe('revokeGrant', () => {
    it('POSTs to /grants/:id/revoke without a body', async () => {
      adapter.mockImplementationOnce(respond(200, { id: 'grant-1' }))

      await expect(client.revokeGrant('grant-1')).resolves.toBeUndefined()

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe('http://admin.test/grants/grant-1/revoke')
      expect(request.body).toBeUndefined()
    })
  })

  describe('activateWalletAddress', () => {
    it('POSTs to /wallet-addresses/:id/activate', async () => {
      adapter.mockImplementationOnce(respond(200, {}))

      await client.activateWalletAddress('wa-1')

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe(
        'http://admin.test/wallet-addresses/wa-1/activate'
      )
    })
  })

  describe('deactivateWalletAddress', () => {
    it('POSTs to /wallet-addresses/:id/deactivate', async () => {
      adapter.mockImplementationOnce(respond(200, {}))

      await client.deactivateWalletAddress('wa-1')

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe(
        'http://admin.test/wallet-addresses/wa-1/deactivate'
      )
    })
  })

  describe('registerWalletAddressKey', () => {
    const walletAddressId = 'wa-1'
    const jwk = {
      alg: 'EdDSA' as const,
      crv: 'Ed25519' as const,
      kid: 'key-1',
      kty: 'OKP' as const,
      x: 'base64url-encoded-public-key'
    }

    it('POSTs the JWK to /wallet-addresses/:id/keys', async () => {
      adapter.mockImplementationOnce(respond(201, { id: 'key-1' }))

      await client.registerWalletAddressKey(jwk, walletAddressId)

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe('http://admin.test/wallet-addresses/wa-1/keys')
      expect(request.body).toEqual(jwk)
    })

    it('returns the key id on 201', async () => {
      adapter.mockImplementationOnce(respond(201, { id: 'key-1' }))

      await expect(
        client.registerWalletAddressKey(jwk, walletAddressId)
      ).resolves.toEqual({
        id: 'key-1'
      })
    })

    it('raises BadRequest on 400', async () => {
      adapter.mockImplementationOnce(
        respond(400, {
          error:
            '3 INVALID_ARGUMENT: JWK must be an Ed25519 public key (alg=EdDSA, kty=OKP, crv=Ed25519)'
        })
      )

      await expect(
        client.registerWalletAddressKey(jwk, walletAddressId)
      ).rejects.toBeInstanceOf(BadRequest)
    })

    it('raises NotFound on 404', async () => {
      adapter.mockImplementationOnce(
        respond(404, {
          error: '5 NOT_FOUND: Wallet Address with id wa-1 does not exist'
        })
      )

      await expect(
        client.registerWalletAddressKey(jwk, walletAddressId)
      ).rejects.toBeInstanceOf(NotFound)
    })

    it('raises Conflict on 409', async () => {
      adapter.mockImplementationOnce(
        respond(409, {
          error:
            '6 ALREADY_EXISTS: Wallet address key with kid bruno-client-key already exists'
        })
      )

      await expect(
        client.registerWalletAddressKey(jwk, walletAddressId)
      ).rejects.toBeInstanceOf(Conflict)
    })
  })

  describe('revokeWalletAddressKey', () => {
    const walletAddressId = 'wa-1'
    const keyId = 'key-1'

    it('POSTs to /wallet-addresses/:id/keys/:keyId/revoke', async () => {
      adapter.mockImplementationOnce(respond(204, {}))

      await client.revokeWalletAddressKey(walletAddressId, keyId)

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe(
        'http://admin.test/wallet-addresses/wa-1/keys/key-1/revoke'
      )
    })

    it('resolves on 204', async () => {
      adapter.mockImplementationOnce(respond(204, {}))

      await expect(
        client.revokeWalletAddressKey(walletAddressId, keyId)
      ).resolves.toBeUndefined()
    })

    it('raises NotFound on 404', async () => {
      adapter.mockImplementationOnce(
        respond(404, {
          error:
            '5 NOT_FOUND: Wallet address key key-1 does not exist for wallet wa-1'
        })
      )

      await expect(
        client.revokeWalletAddressKey(walletAddressId, keyId)
      ).rejects.toBeInstanceOf(NotFound)
    })

    it('raises Conflict on 409', async () => {
      adapter.mockImplementationOnce(
        respond(409, {
          error:
            '9 FAILED_PRECONDITION: Wallet address key key-1 is already revoked'
        })
      )

      await expect(
        client.revokeWalletAddressKey(walletAddressId, keyId)
      ).rejects.toBeInstanceOf(Conflict)
    })
  })

  describe('createQuote', () => {
    const quote = {
      createdAt: '2026-10-28T11:00:00.000Z',
      state: 'COMPLETED',
      id: 'quote-1',
      paymentIntentId: 'pi-1',
      senderWalletAddress: 'https://ilp.test/alice',
      senderWalletAddressId: 'wa-1',
      expiresAt: '2026-10-28T12:00:00.000Z',
      debitAmount: '1000',
      receiveAmount: '1000',
      exchangeRate: 1
    }
    const args = {
      id: 'quote-1',
      walletAddress: 'https://ilp.test/alice',
      debitAmount: '1000',
      paymentIntentId: 'pi-1'
    }

    it('POSTs the quote details to /quotes and returns the quote', async () => {
      adapter.mockImplementationOnce(respond(201, quote))

      await expect(client.createQuote(args)).resolves.toEqual(quote)

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe('http://admin.test/quotes')
      expect(request.body).toEqual(args)
    })
  })

  describe('getQuoteById', () => {
    const quote = {
      createdAt: '2026-10-28T11:00:00.000Z',
      state: 'COMPLETED',
      id: 'quote-1',
      paymentIntentId: 'pi-1',
      senderWalletAddress: 'https://ilp.test/alice',
      senderWalletAddressId: 'wa-1',
      expiresAt: '2026-10-28T12:00:00.000Z',
      debitAmount: '1000',
      receiveAmount: '1000',
      exchangeRate: 1
    }

    it('GETs the quote details from /payment-intents/:paymentIntentId/quotes/:quoteId', async () => {
      adapter.mockImplementationOnce(respond(200, quote))

      await client.getQuoteById('pi-1', 'quote-1')

      const request = lastRequest(adapter)
      expect(request.method).toBe('GET')
      expect(request.url).toBe(
        'http://admin.test/payment-intents/pi-1/quotes/quote-1'
      )
    })

    it('returns the quote on 200', async () => {
      adapter.mockImplementationOnce(respond(200, quote))

      await expect(client.getQuoteById('pi-1', 'quote-1')).resolves.toEqual(
        quote
      )
    })

    it('raises NotFound on 404', async () => {
      adapter.mockImplementationOnce(
        respond(404, { error: "Quote 'quote-1' not found" })
      )

      await expect(
        client.getQuoteById('pi-1', 'quote-1')
      ).rejects.toBeInstanceOf(NotFound)
    })
  })

  describe('createPayment', () => {
    const payment = {
      createdAt: '2026-10-28T11:00:00.000Z',
      state: 'CREATED',
      id: 'payment-1',
      paymentIntentId: 'pi-1',
      senderWalletAddress: 'https://ilp.test/alice',
      senderWalletAddressId: 'wa-1',
      debitAmount: { value: '1000', assetCode: 'USD', assetScale: 2 },
      receiveAmount: { value: '1000', assetCode: 'USD', assetScale: 2 }
    }
    const args = {
      walletAddress: 'https://ilp.test/alice',
      paymentIntentId: 'pi-1'
    }

    it('POSTs the payment details to /payments and returns the payment', async () => {
      adapter.mockImplementationOnce(respond(201, payment))

      await expect(client.createPayment(args)).resolves.toEqual({
        id: payment.id,
        paymentIntentId: payment.paymentIntentId
      })

      const request = lastRequest(adapter)
      expect(request.method).toBe('POST')
      expect(request.url).toBe('http://admin.test/payments')
      expect(request.body).toEqual(args)
    })

    it('raises NotFound on 404', async () => {
      adapter.mockImplementationOnce(
        respond(404, {
          error: "Wallet address 'https://ilp.test/alice' not found"
        })
      )

      await expect(client.createPayment(args)).rejects.toBeInstanceOf(NotFound)
    })
  })
})
