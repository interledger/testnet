import { createPrivateKey } from 'crypto'
import type {
  AuthenticatedClient,
  WalletAddress
} from '@interledger/open-payments'
import { BadRequest } from '@shared/backend'
import { Logger } from 'winston'
import { Env } from '@/config/env'

const REQUEST_TIMEOUT_MS = 10_000

export type RemoteWalletAddress = Pick<
  WalletAddress,
  'id' | 'publicName' | 'assetCode' | 'assetScale' | 'authServer'
> & { resourceServer: string }

type RemoteClient = {
  walletAddress: Pick<AuthenticatedClient['walletAddress'], 'get'>
  grant: Pick<AuthenticatedClient['grant'], 'request'>
  incomingPayment: Pick<AuthenticatedClient['incomingPayment'], 'create'>
}

interface CreateRemoteIncomingPaymentArgs {
  walletAddress: RemoteWalletAddress
  /** In the receiver's asset. Left out when the sender's amount is fixed. */
  incomingAmount?: bigint
  expiresAt: Date
  description?: string
}

/**
 * The wallet as an Open Payments client of other providers: it creates the
 * incoming payments that its users pay there. Off unless the client's key is
 * configured (OPEN_PAYMENTS_CLIENT_*).
 */
export class OpenPaymentsClient {
  constructor(
    private connect: (() => Promise<RemoteClient>) | undefined,
    private logger: Logger
  ) {}

  get isConfigured(): boolean {
    return this.connect !== undefined
  }

  async getWalletAddress(url: string): Promise<RemoteWalletAddress> {
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') {
      throw new BadRequest('Invalid receiver wallet address')
    }
    return this.attempt(
      `reading wallet address ${url}`,
      'Could not read the receiver wallet address',
      async (client) =>
        (await client.walletAddress.get({ url })) as RemoteWalletAddress
    )
  }

  /** Creates an incoming payment and returns its URL. */
  async createIncomingPayment(
    args: CreateRemoteIncomingPaymentArgs
  ): Promise<string> {
    const { walletAddress, incomingAmount, expiresAt, description } = args

    return this.attempt(
      `creating an incoming payment for ${walletAddress.id}`,
      "The receiver's wallet provider did not accept the payment",
      async (client) => {
        const grant = await client.grant.request(
          { url: walletAddress.authServer },
          {
            access_token: {
              access: [{ type: 'incoming-payment', actions: ['create'] }]
            }
          }
        )
        if (!('access_token' in grant) || !grant.access_token?.value) {
          throw new Error('the grant needs interaction')
        }

        const payment = await client.incomingPayment.create(
          {
            url: walletAddress.resourceServer,
            accessToken: grant.access_token.value
          },
          {
            walletAddress: walletAddress.id,
            ...(incomingAmount !== undefined && {
              incomingAmount: {
                value: incomingAmount.toString(),
                assetCode: walletAddress.assetCode,
                assetScale: walletAddress.assetScale
              }
            }),
            expiresAt: expiresAt.toISOString(),
            ...(description && { metadata: { description } })
          }
        )
        return payment.id
      }
    )
  }

  private async attempt<T>(
    what: string,
    userMessage: string,
    run: (client: RemoteClient) => Promise<T>
  ): Promise<T> {
    if (!this.connect) {
      throw new BadRequest(
        'Sending to wallet addresses at other providers is not supported yet'
      )
    }
    try {
      return await run(await this.connect())
    } catch (e) {
      const { message, description } = e as Error & { description?: string }
      this.logger.error(
        `Open Payments client failed ${what}: ${description ?? message}`
      )
      throw new BadRequest(userMessage)
    }
  }
}

export function createOpenPaymentsClient(
  env: Env,
  logger: Logger
): OpenPaymentsClient {
  const {
    OPEN_PAYMENTS_CLIENT_PRIVATE_KEY: pem,
    OPEN_PAYMENTS_CLIENT_KEY_ID: keyId,
    OPEN_PAYMENTS_CLIENT_WALLET_ADDRESS_URL: walletAddressUrl
  } = env
  const childLogger = logger.child({ service: OpenPaymentsClient.name })
  if (!pem || !keyId || !walletAddressUrl) {
    return new OpenPaymentsClient(undefined, childLogger)
  }

  const privateKey = createPrivateKey(pem)
  let client: Promise<RemoteClient> | undefined
  return new OpenPaymentsClient(() => {
    // Loaded on first use: the library pulls in an ES module. It gets no
    // logger, as at debug level it logs access tokens.
    client ??= import('@interledger/open-payments').then(
      ({ createAuthenticatedClient }) =>
        createAuthenticatedClient({
          walletAddressUrl,
          privateKey,
          keyId,
          requestTimeoutMs: REQUEST_TIMEOUT_MS
        })
    )
    client.catch(() => (client = undefined))
    return client
  }, childLogger)
}
