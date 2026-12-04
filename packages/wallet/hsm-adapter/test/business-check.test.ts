import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AuthorisationResult,
  type BusinessCheckInput
} from '@interledger/hsm-atalla-issuer'
import type { Logger } from '@interledger/hsm-atalla-transport'
import {
  createBusinessCheck,
  type Fetch,
  type WalletAddress
} from '../src/business-check'

const silent: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child: () => silent
}

const config = {
  backendUrl: 'http://backend:3003/',
  timeoutMs: 1000
}

const alice: WalletAddress = {
  url: 'https://ilp.example/alice',
  active: true,
  assetCode: 'EUR',
  assetScale: 2
}

function input(
  walletAddress: string | null = '$ilp.example/alice',
  assetCode = 'EUR'
): BusinessCheckInput {
  const tlv = new Map<string, Uint8Array>()
  if (walletAddress !== null) {
    tlv.set('DFF101', new TextEncoder().encode(walletAddress))
  }
  return {
    amount: { value: '1250', assetCode, assetScale: 2 },
    tlv,
    transaction: {} as BusinessCheckInput['transaction'],
    pinProvided: false
  }
}

function backend(
  status: number,
  result?: WalletAddress,
  requests: { url: string; init: RequestInit }[] = [],
  funds: { status: number; sufficient?: boolean } = {
    status: 200,
    sufficient: true
  }
): Fetch {
  return (async (url: string, init: RequestInit) => {
    requests.push({ url, init })
    const answer = new URL(url).pathname.endsWith('/funds')
      ? { status: funds.status, result: { sufficient: funds.sufficient } }
      : { status, result }
    return new Response(
      JSON.stringify({ success: answer.status < 400, result: answer.result }),
      { status: answer.status }
    )
  }) as Fetch
}

const declined = { passed: false, result: AuthorisationResult.DECLINED }

test('passes an active EUR wallet address with enough funds', async () => {
  const requests: { url: string; init: RequestInit }[] = []
  const check = createBusinessCheck(
    config,
    silent,
    backend(200, alice, requests)
  )

  assert.deepEqual(await check(input()), { passed: true })
  assert.equal(
    requests[0].url,
    'http://backend:3003/internal/wallet-addresses?url=https%3A%2F%2Filp.example%2Falice'
  )
  assert.equal(
    requests[1].url,
    'http://backend:3003/internal/wallet-addresses/funds?url=https%3A%2F%2Filp.example%2Falice&value=1250&assetCode=EUR&assetScale=2'
  )
})

test('declines with insufficient funds when the balance is too low', async () => {
  const check = createBusinessCheck(
    config,
    silent,
    backend(200, alice, [], { status: 200, sufficient: false })
  )

  assert.deepEqual(await check(input()), {
    passed: false,
    result: AuthorisationResult.INSUFFICIENT_FUNDS
  })
})

test('declines without waiting for the balance, and cancels its request', async () => {
  let balanceSignal: AbortSignal | undefined
  const fetchFn = (async (url: string, init: RequestInit) => {
    if (new URL(url).pathname.endsWith('/funds')) {
      balanceSignal = init.signal!
      return new Promise((_, reject) =>
        balanceSignal!.addEventListener('abort', () =>
          reject(balanceSignal!.reason)
        )
      )
    }
    return new Response(
      JSON.stringify({ success: true, result: { ...alice, active: false } })
    )
  }) as Fetch

  assert.deepEqual(
    await createBusinessCheck(config, silent, fetchFn)(input()),
    declined
  )
  assert.equal(balanceSignal?.aborted, true)
})

test('throws when the balance cannot be read', async () => {
  for (const status of [404, 500]) {
    await assert.rejects(
      createBusinessCheck(
        config,
        silent,
        backend(200, alice, [], { status })
      )(input()),
      /wallet backend/
    )
  }
})

test('declines a card without a wallet address, without asking the backend', async () => {
  const requests: { url: string; init: RequestInit }[] = []
  const check = createBusinessCheck(
    config,
    silent,
    backend(200, alice, requests)
  )

  assert.deepEqual(await check(input(null)), declined)
  assert.deepEqual(await check(input('')), declined)
  assert.equal(requests.length, 0)
})

test('declines a wallet address the backend does not know', async () => {
  const check = createBusinessCheck(config, silent, backend(404))

  assert.deepEqual(await check(input()), declined)
})

test('declines an inactive wallet address', async () => {
  const check = createBusinessCheck(
    config,
    silent,
    backend(200, { ...alice, active: false })
  )

  assert.deepEqual(await check(input()), declined)
})

test('declines a currency other than EUR', async () => {
  const check = createBusinessCheck(
    config,
    silent,
    backend(200, { ...alice, assetCode: 'USD' })
  )

  assert.deepEqual(await check(input('$ilp.example/alice', 'USD')), declined)
})

test('declines an account in another asset', async () => {
  const check = createBusinessCheck(
    config,
    silent,
    backend(200, { ...alice, assetCode: 'USD' })
  )

  assert.deepEqual(await check(input()), declined)
})

test('throws when the backend cannot answer', async () => {
  const failures: [Fetch, RegExp][] = [
    [backend(500), /wallet backend answered 500/],
    [backend(401), /wallet backend answered 401/],
    [
      (async () => {
        throw new Error('ECONNREFUSED')
      }) as Fetch,
      /ECONNREFUSED/
    ]
  ]
  for (const [fetchFn, message] of failures) {
    await assert.rejects(
      createBusinessCheck(config, silent, fetchFn)(input()),
      message
    )
  }
})

test('gives up after the timeout, or when the call is aborted', async () => {
  const hang = ((_: string, init: RequestInit) =>
    new Promise((_, reject) =>
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
    )) as Fetch
  await assert.rejects(
    createBusinessCheck({ ...config, timeoutMs: 10 }, silent, hang)(input()),
    /timeout|aborted/i
  )

  const caller = new AbortController()
  const pending = createBusinessCheck(
    config,
    silent,
    hang
  )(input(), caller.signal)
  caller.abort(new Error('caller went away'))
  await assert.rejects(pending, /caller went away/)
})
