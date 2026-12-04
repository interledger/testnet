import {
  AuthorisationResult,
  type BusinessCheck,
  type BusinessCheckInput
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

interface Decline {
  reason: string
  result: AuthorisationResult.DECLINED | AuthorisationResult.INSUFFICIENT_FUNDS
}

interface Backend {
  hasFunds(
    walletAddress: WalletAddress,
    amount: BusinessCheckInput['amount']
  ): Promise<boolean>
}

type Check = (
  input: BusinessCheckInput,
  walletAddress: WalletAddress,
  backend: Backend
) => Decline | undefined | Promise<Decline | undefined>

const decline = (reason: string): Decline => ({
  reason,
  result: AuthorisationResult.DECLINED
})

const checks: Check[] = [
  (_, walletAddress) =>
    walletAddress.active ? undefined : decline('wallet address is not active'),
  ({ amount }) =>
    amount.assetCode === CARD_CURRENCY
      ? undefined
      : decline(`currency ${amount.assetCode} is not supported`),
  ({ amount }, walletAddress) =>
    amount.assetCode === walletAddress.assetCode
      ? undefined
      : decline(
          `account holds ${walletAddress.assetCode}, not ${amount.assetCode}`
        ),
  async ({ amount }, walletAddress, backend) =>
    (await backend.hasFunds(walletAddress, amount))
      ? undefined
      : {
          reason: 'balance is too low',
          result: AuthorisationResult.INSUFFICIENT_FUNDS
        }
]

async function firstDecline(
  input: BusinessCheckInput,
  walletAddress: WalletAddress,
  backend: Backend
): Promise<Decline | undefined> {
  const runs = checks.map(async (check) => check(input, walletAddress, backend))
  return Promise.race([
    ...runs.map((run) =>
      run.then((result) => result ?? new Promise<never>(() => {}))
    ),
    Promise.all(runs).then(() => undefined)
  ])
}

export function createBusinessCheck(
  config: BusinessCheckConfig,
  logger: Logger,
  fetchFn: Fetch = fetch
): BusinessCheck {
  const baseUrl = config.backendUrl.replace(/\/+$/, '')

  const get = async <T>(
    path: string,
    query: Record<string, string>,
    signal?: AbortSignal
  ): Promise<T | undefined> => {
    const timeout = AbortSignal.timeout(config.timeoutMs)
    const response = await fetchFn(
      `${baseUrl}${path}?${new URLSearchParams(query)}`,
      { signal: signal ? AbortSignal.any([signal, timeout]) : timeout }
    )
    if (response.status === 404) return undefined
    if (!response.ok) {
      throw new Error(`wallet backend answered ${response.status}`)
    }
    const body = (await response.json()) as { result: T }
    return body.result
  }

  return async (input, signal) => {
    const tag = input.tlv.get(CARDHOLDER_WALLET_ADDRESS_TAG)
    const url = tag
      ? new TextDecoder().decode(tag).trim().replace(/^\$/, 'https://')
      : ''
    const walletAddress = url
      ? await get<WalletAddress>('/internal/wallet-addresses', { url }, signal)
      : undefined

    const settled = new AbortController()
    const checkSignal = signal
      ? AbortSignal.any([signal, settled.signal])
      : settled.signal

    const backend: Backend = {
      async hasFunds(walletAddress, amount) {
        const funds = await get<{ sufficient: boolean }>(
          '/internal/wallet-addresses/funds',
          {
            url: walletAddress.url,
            value: amount.value,
            assetCode: amount.assetCode,
            assetScale: String(amount.assetScale)
          },
          checkSignal
        )
        if (!funds) {
          throw new Error('wallet backend does not know the wallet address')
        }
        return funds.sufficient
      }
    }

    const result = walletAddress
      ? await firstDecline(input, walletAddress, backend).finally(() =>
          settled.abort()
        )
      : decline('wallet address is not known')

    if (result) {
      logger.info({ reason: result.reason }, 'business check declined')
      return { passed: false, result: result.result }
    }
    return { passed: true }
  }
}
