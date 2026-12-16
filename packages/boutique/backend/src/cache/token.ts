import {
  AccessToken,
  AuthenticatedClient,
  Grant,
  WalletAddress,
  isPendingGrant
} from '@interledger/open-payments'
import { Env } from '@/config/env'
import { Logger } from 'winston'
import { replaceHost } from '@/shared/utils'
import { InMemoryCache, InternalServerError } from '@shared/backend'

export class TokenCache extends InMemoryCache<string> {
  private walletAddress!: WalletAddress
  private manageUrl!: string
  private grantContinuation?: Grant['continue']
  private pendingRefresh?: Promise<string>

  constructor(
    private env: Env,
    private logger: Logger,
    private opClient: AuthenticatedClient
  ) {
    super()
  }

  async get(key: string): Promise<string> {
    const cached = this.cache.get(key)
    const now = Date.now()

    // An expired token is replaced with a new grant rather than rotated:
    // Rhyza refuses to rotate expired access tokens.
    if (!cached || (cached.expires !== null && cached.expires < now)) {
      return await this.refresh(() => this.requestNewToken())
    }

    if (cached.expires !== null && cached.createdAt !== undefined) {
      const halfway = cached.createdAt + (cached.expires - cached.createdAt) / 2
      if (now >= halfway) {
        return await this.refresh(async () => {
          try {
            const rotatedToken = await this.rotateToken(cached.data)
            return rotatedToken.access_token.value
          } catch (err) {
            this.logger.warn(
              `Could not rotate access token, requesting a new grant: ${err}`
            )
            return await this.requestNewToken()
          }
        })
      }
    }

    return cached.data
  }

  /**
   * Shares one refresh between concurrent callers, so that they do not each
   * request (and leak) a grant or rotate a token another caller just rotated.
   */
  private refresh(fn: () => Promise<string>): Promise<string> {
    if (!this.pendingRefresh) {
      this.pendingRefresh = fn().finally(() => {
        this.pendingRefresh = undefined
      })
    }
    return this.pendingRefresh
  }

  private async requestNewToken(): Promise<string> {
    this.walletAddress = await this.opClient.walletAddress.get({
      url: this.env.PAYMENT_POINTER
    })
    const grant = await this.getGrant()
    if (!grant.access_token) {
      this.logger.error('Grant missing access_token.')
      throw new InternalServerError()
    }
    this.cacheToken({ access_token: grant.access_token })

    const previousGrant = this.grantContinuation
    this.grantContinuation = grant.continue
    if (previousGrant) {
      await this.revokeGrant(previousGrant)
    }

    return grant.access_token.value
  }

  private async revokeGrant(grant: Grant['continue']): Promise<void> {
    let url = grant.uri
    if (this.env.NODE_ENV === 'development') {
      url = replaceHost(url)
    }
    try {
      await this.opClient.grant.cancel({
        url,
        accessToken: grant.access_token.value
      })
    } catch (err) {
      this.logger.warn(
        `Could not revoke the previous incoming payment grant: ${err}`
      )
    }
  }

  private async rotateToken(token: string): Promise<AccessToken> {
    const refresh = await this.opClient.token.rotate({
      accessToken: token,
      url: this.manageUrl
    })
    this.cacheToken(refresh)
    return refresh
  }

  private cacheToken(token: AccessToken): void {
    this.set(
      'accessToken',
      token.access_token.value,
      token.access_token.expires_in !== undefined
        ? token.access_token.expires_in * 1000
        : undefined
    )

    /**
     * If we change AUTH_SERVER_DOMAIN environment variable to
     * `http://rafiki-auth:3006` we would not be able to redirect
     * the user, because it will try navigate to
     * `http://rafiki-auth:3006/interact/...` which is only available
     * in the Docker container.
     */
    let manageUrl = token.access_token.manage
    if (this.env.NODE_ENV === 'development') {
      manageUrl = replaceHost(manageUrl)
    }
    this.manageUrl = manageUrl
  }

  private async getGrant(): Promise<Grant> {
    const grant = await this.opClient.grant.request(
      { url: this.walletAddress.authServer },
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore: 'interact' should be optional
      {
        access_token: {
          access: [
            {
              type: 'incoming-payment',
              actions: ['read-all', 'create']
            }
          ]
        }
      }
    )

    if (isPendingGrant(grant)) {
      this.logger.error('Expected non-interactive incoming payment grant.')
      throw new InternalServerError()
    }

    return grant
  }
}
