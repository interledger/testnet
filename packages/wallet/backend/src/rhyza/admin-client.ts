import { HttpClient } from '@/rhyza/http-client'
import {
  Asset,
  PaymentMetadata,
  WalletAddress,
  Payment,
  Pagination,
  Quote,
  PaymentState,
  AdminGrant,
  GrantState
} from '@/rhyza/types'

interface AssetCreateResponse {
  code: string
}

export interface CreateWalletAddressArgs {
  pathName: string
  assetCode: string
  publicName: string
  isActive?: boolean
}

interface WalletAddressCreateResponse {
  id: string
  address: string
}

export interface CreatePaymentIntentArgs {
  walletAddress: string
  incomingAmount?: string
  expiresAt?: string
  metadata?: PaymentMetadata
}

export type ListPaymentsArgs = {
  walletAddressId?: string
  paymentIntentId?: string
  cursor?: string
  first?: number
  last?: number
  sortOrder?: 'asc' | 'desc'
}

export interface ListPaymentsResponse {
  result: Payment[]
  pagination: Pagination
}

export type ListGrantsArgs = {
  walletAddress: string[]
  state?: GrantState
  cursor?: string
  first?: number
  last?: number
  sortOrder?: 'asc' | 'desc'
}

export interface ListGrantsResponse {
  result: AdminGrant[]
  pagination: Pagination
}

interface ListAssetsResponse {
  assets: {
    code: string
    scale: number
  }[]
}

export interface RegisterWalletAddressKeyArgs {
  /** Cryptographic algorithm used with the key. The only allowed value is `EdDSA`. */
  alg: 'EdDSA'
  /** Cryptographic curve that the key pair is derived from. The only allowed value is `Ed25519`. */
  crv: 'Ed25519'
  /** Unique identifier for the key. */
  kid: string
  /** Key type. The only allowed value is `OKP`. */
  kty: 'OKP'
  /** Base64 url-encoded public key. */
  x: string
  /** Intended use of the key. */
  use?: 'sig'
}

export interface RegisterWalletAddressPasskeyArgs {
  /** Base64url credential ID. Also the identifier used to revoke the passkey. */
  credentialId: string
  /** Base64url COSE public key. */
  publicKey: string
  /** WebAuthn relying party ID the passkey is registered under. */
  rpId: string
  transports?: string[]
}

export interface WalletAddressPasskey {
  credentialId: string
  publicKey: string
  rpId: string
  transports?: string[]
  revoked: boolean
  revokedAt?: string
}

export interface PaymentIntentAmount {
  value: string
  assetCode: string
  assetScale: number
}

export interface GetPaymentIntentResponse {
  id: string
  createdAt: string
  state: 'CREATED' | 'COMPLETED'
  destination: string
  walletAddress: string
  incomingAmount?: PaymentIntentAmount
  receivedAmount: PaymentIntentAmount
  expiresAt?: string
  destinationIlpAddress?: string
}

type QuoteAmount =
  | { debitAmount: string; receiveAmount?: never }
  | { receiveAmount: string; debitAmount?: never }

type QuoteCreate = {
  id: string
  walletAddress: string
} & QuoteAmount

export type QuoteCreateFromPaymentIntentId = QuoteCreate & {
  paymentIntentId: string
}

export type QuoteCreateFromPaymentIntentUrl = QuoteCreate & {
  paymentIntentUrl: string
}

export interface CancelPaymentArgs {
  paymentIntentId: string
  id: string
  reason?: string
}

interface CancelPaymentResponse {
  id: string
}

interface PaymentCreateFromPaymentIntentIdArgs {
  id?: string
  walletAddress: string
  quoteId?: string
  debitAmount?: number
  metadata?: PaymentMetadata
  paymentIntentId: string
}

export class RhyzaAdminClient {
  constructor(private http: HttpClient) {}

  async createAsset(code: string, scale: number): Promise<Asset> {
    const response = await this.http.post<AssetCreateResponse>('/assets', {
      code,
      scale
    })
    // The response carries only the code.
    return { code: response.code, scale }
  }

  async createWalletAddress(
    args: CreateWalletAddressArgs
  ): Promise<WalletAddress> {
    const response = await this.http.post<WalletAddressCreateResponse>(
      '/wallet-addresses',
      args
    )
    return { id: response.id, address: response.address }
  }

  async createPaymentIntent(
    args: CreatePaymentIntentArgs
  ): Promise<{ id: string; openPaymentsUrl: string }> {
    const response = await this.http.post<{
      id: string
      openPaymentsUrl: string
    }>('/payment-intents', args)
    return { id: response.id, openPaymentsUrl: response.openPaymentsUrl }
  }

  async getPaymentIntentById(id: string): Promise<GetPaymentIntentResponse> {
    const response = await this.http.get<GetPaymentIntentResponse>(
      `/payment-intents/${id}`
    )

    return response
  }

  async listPayments(args: ListPaymentsArgs): Promise<ListPaymentsResponse> {
    return this.http.get<ListPaymentsResponse>('/payments', { params: args })
  }

  async listAssets(): Promise<Asset[]> {
    const response = await this.http.get<ListAssetsResponse>('/assets')

    return response.assets.map(({ code, scale }) => ({ code, scale }))
  }

  async activateWalletAddress(id: string): Promise<void> {
    await this.http.post(`/wallet-addresses/${id}/activate`)
  }

  async deactivateWalletAddress(id: string): Promise<void> {
    await this.http.post(`/wallet-addresses/${id}/deactivate`)
  }

  async registerWalletAddressKey(
    jwk: RegisterWalletAddressKeyArgs,
    walletAddressId: string
  ): Promise<{ id: string }> {
    const response = await this.http.post<{ id: string }>(
      `/wallet-addresses/${walletAddressId}/keys`,
      jwk
    )
    return { id: response.id }
  }

  async revokeWalletAddressKey(
    walletAddressId: string,
    keyId: string
  ): Promise<void> {
    await this.http.post<void>(
      `/wallet-addresses/${walletAddressId}/keys/${keyId}/revoke`
    )
  }

  async registerWalletAddressPasskey(
    walletAddressId: string,
    passkey: RegisterWalletAddressPasskeyArgs
  ): Promise<void> {
    await this.http.post(
      `/wallet-addresses/${walletAddressId}/passkeys`,
      passkey
    )
  }

  async listWalletAddressPasskeys(
    walletAddressId: string
  ): Promise<WalletAddressPasskey[]> {
    const response = await this.http.get<{ passkeys: WalletAddressPasskey[] }>(
      `/wallet-addresses/${walletAddressId}/passkeys`
    )
    return response.passkeys
  }

  async revokeWalletAddressPasskey(
    walletAddressId: string,
    credentialId: string
  ): Promise<void> {
    await this.http.post<void>(
      `/wallet-addresses/${walletAddressId}/passkeys/${encodeURIComponent(credentialId)}/revoke`
    )
  }

  async createQuote(
    args: QuoteCreateFromPaymentIntentId | QuoteCreateFromPaymentIntentUrl
  ): Promise<Quote> {
    return this.http.post<Quote>('/quotes', args)
  }

  async createPayment(
    args: PaymentCreateFromPaymentIntentIdArgs
  ): Promise<{ id: string; paymentIntentId: string }> {
    const response = await this.http.post<Payment>('/payments', args)
    return {
      id: response.id,
      paymentIntentId: response.paymentIntentId
    }
  }

  async cancelPayment(args: CancelPaymentArgs): Promise<{ id: string }> {
    const response = await this.http.post<CancelPaymentResponse>(
      `/payment-intents/${encodeURIComponent(args.paymentIntentId)}/payments/${encodeURIComponent(args.id)}/cancel`,
      { reason: args.reason }
    )
    return { id: response.id }
  }

  async approvePayment(
    paymentIntentId: string,
    id: string
  ): Promise<{ id: string; state: PaymentState }> {
    return this.http.post<{ id: string; state: PaymentState }>(
      `/payment-intents/${encodeURIComponent(paymentIntentId)}/payments/${encodeURIComponent(id)}/approve`
    )
  }

  async getQuoteById(paymentIntentId: string, quoteId: string): Promise<Quote> {
    return this.http.get<Quote>(
      `/payment-intents/${encodeURIComponent(paymentIntentId)}/quotes/${encodeURIComponent(quoteId)}`
    )
  }

  async listGrants(args: ListGrantsArgs): Promise<ListGrantsResponse> {
    // An empty filter would list every grant
    if (!args.walletAddress.length) {
      return {
        result: [],
        pagination: { hasNextPage: false, hasPreviousPage: false }
      }
    }

    return this.http.get<ListGrantsResponse>('/grants', { params: args })
  }

  async getGrant(id: string): Promise<AdminGrant> {
    return this.http.get<AdminGrant>(`/grants/${encodeURIComponent(id)}`)
  }

  async revokeGrant(id: string): Promise<void> {
    await this.http.post<{ id: string }>(
      `/grants/${encodeURIComponent(id)}/revoke`
    )
  }
}
