import {
  AuthorisationResult,
  type BusinessCheck,
  type BusinessCheckInput,
  type BusinessCheckResult
} from '@interledger/hsm-atalla-issuer'
import type { Logger } from '@interledger/hsm-atalla-transport'

const CARDHOLDER_WALLET_ADDRESS_TAG = 'DFF101'
const CARD_CURRENCY = 'EUR'

export interface BusinessCheckConfig {
  backendUrl: string
  timeoutMs: number
}

export interface WalletAddress {
  url: string
  active: boolean
  assetCode: string
  assetScale: number
}

export type Fetch = typeof fetch

type Check = (
  input: BusinessCheckInput,
  walletAddress: WalletAddress
) => string | undefined

const checks: Check[] = [
  (_, walletAddress) =>
    walletAddress.active ? undefined : 'wallet address is not active',
  ({ amount }) =>
    amount.assetCode === CARD_CURRENCY
      ? undefined
      : `currency ${amount.assetCode} is not supported`,
  ({ amount }, walletAddress) =>
    amount.assetCode === walletAddress.assetCode
      ? undefined
      : `account holds ${walletAddress.assetCode}, not ${amount.assetCode}`
]

const declined: BusinessCheckResult = {
  passed: false,
  result: AuthorisationResult.DECLINED
}

export function createBusinessCheck(
  config: BusinessCheckConfig,
  logger: Logger,
  fetchFn: Fetch = fetch
): BusinessCheck {
  const getWalletAddress = async (
    url: string,
    signal?: AbortSignal
  ): Promise<WalletAddress | undefined> => {
    const timeout = AbortSignal.timeout(config.timeoutMs)
    const response = await fetchFn(
      `${config.backendUrl.replace(/\/+$/, '')}/internal/wallet-addresses?url=${encodeURIComponent(url)}`,
      {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      }
    )
    if (response.status === 404) return undefined
    if (!response.ok) {
      throw new Error(`wallet backend answered ${response.status}`)
    }
    const body = (await response.json()) as { result: WalletAddress }
    return body.result
  }

  return async (input, signal) => {
    const tag = input.tlv.get(CARDHOLDER_WALLET_ADDRESS_TAG)
    const url = tag
      ? new TextDecoder().decode(tag).trim().replace(/^\$/, 'https://')
      : ''
    const walletAddress = url ? await getWalletAddress(url, signal) : undefined
    const reason = walletAddress
      ? checks.map((check) => check(input, walletAddress)).find(Boolean)
      : 'wallet address is not known'

    if (reason) {
      logger.info({ reason }, 'business check declined')
      return declined
    }
    return { passed: true }
  }
}
