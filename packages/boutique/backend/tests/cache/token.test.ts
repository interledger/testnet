import { AuthenticatedClient } from '@interledger/open-payments'
import { Logger } from 'winston'
import { TokenCache } from '@/cache/token'
import { Env } from '@/config/env'

const walletAddress = {
  id: 'https://ilp.example.com/boutique',
  authServer: 'https://auth.example.com',
  resourceServer: 'https://ilp.example.com',
  assetCode: 'USD',
  assetScale: 2,
  publicName: 'Boutique'
}

function accessToken(value: string, expiresIn = 600) {
  return {
    value,
    manage: `https://auth.example.com/token/${value}`,
    expires_in: expiresIn,
    access: [{ type: 'incoming-payment', actions: ['read-all', 'create'] }]
  }
}

describe('TokenCache', () => {
  let grantRequest: jest.Mock
  let tokenRotate: jest.Mock
  let grantCancel: jest.Mock
  let cache: TokenCache

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') })
    grantRequest = jest.fn()
    tokenRotate = jest.fn()
    grantCancel = jest.fn().mockResolvedValue(undefined)
    const opClient = {
      walletAddress: { get: jest.fn().mockResolvedValue(walletAddress) },
      grant: { request: grantRequest, cancel: grantCancel },
      token: { rotate: tokenRotate }
    } as unknown as AuthenticatedClient
    const logger = {
      error: jest.fn(),
      warn: jest.fn()
    } as unknown as Logger
    cache = new TokenCache(
      { PAYMENT_POINTER: walletAddress.id, NODE_ENV: 'test' } as Env,
      logger,
      opClient
    )
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('reuses the token while it is in its first half of life', async () => {
    grantRequest.mockResolvedValueOnce({ access_token: accessToken('t1') })

    await expect(cache.get('accessToken')).resolves.toBe('t1')
    jest.advanceTimersByTime(60_000)
    await expect(cache.get('accessToken')).resolves.toBe('t1')

    expect(grantRequest).toHaveBeenCalledTimes(1)
    expect(tokenRotate).not.toHaveBeenCalled()
  })

  it('rotates the token past half of its lifetime', async () => {
    grantRequest.mockResolvedValueOnce({ access_token: accessToken('t1') })
    tokenRotate.mockResolvedValueOnce({ access_token: accessToken('t2') })

    await cache.get('accessToken')
    jest.advanceTimersByTime(301_000)

    await expect(cache.get('accessToken')).resolves.toBe('t2')
    expect(tokenRotate).toHaveBeenCalledTimes(1)
  })

  it('requests a new grant when rotation fails', async () => {
    grantRequest
      .mockResolvedValueOnce({ access_token: accessToken('t1') })
      .mockResolvedValueOnce({ access_token: accessToken('t2') })
    tokenRotate.mockRejectedValueOnce(new Error('invalid_rotation'))

    await cache.get('accessToken')
    jest.advanceTimersByTime(301_000)

    await expect(cache.get('accessToken')).resolves.toBe('t2')
    expect(grantRequest).toHaveBeenCalledTimes(2)
  })

  it('requests a new grant instead of rotating an expired token', async () => {
    grantRequest
      .mockResolvedValueOnce({ access_token: accessToken('t1') })
      .mockResolvedValueOnce({ access_token: accessToken('t2') })

    await cache.get('accessToken')
    jest.advanceTimersByTime(601_000)

    await expect(cache.get('accessToken')).resolves.toBe('t2')
    expect(tokenRotate).not.toHaveBeenCalled()
  })

  it('shares one grant request between concurrent callers', async () => {
    grantRequest.mockResolvedValueOnce({ access_token: accessToken('t1') })

    await expect(
      Promise.all([cache.get('accessToken'), cache.get('accessToken')])
    ).resolves.toEqual(['t1', 't1'])
    expect(grantRequest).toHaveBeenCalledTimes(1)
  })

  it('revokes the previous grant when requesting a new one', async () => {
    grantRequest
      .mockResolvedValueOnce({
        access_token: accessToken('t1'),
        continue: {
          uri: 'https://auth.example.com/continue/g1',
          access_token: { value: 'c1' }
        }
      })
      .mockResolvedValueOnce({
        access_token: accessToken('t2'),
        continue: {
          uri: 'https://auth.example.com/continue/g2',
          access_token: { value: 'c2' }
        }
      })

    await cache.get('accessToken')
    jest.advanceTimersByTime(601_000)

    await expect(cache.get('accessToken')).resolves.toBe('t2')
    expect(grantCancel).toHaveBeenCalledTimes(1)
    expect(grantCancel).toHaveBeenCalledWith({
      url: 'https://auth.example.com/continue/g1',
      accessToken: 'c1'
    })
  })

  it('still returns the new token if revoking the old grant fails', async () => {
    grantRequest
      .mockResolvedValueOnce({
        access_token: accessToken('t1'),
        continue: {
          uri: 'https://auth.example.com/continue/g1',
          access_token: { value: 'c1' }
        }
      })
      .mockResolvedValueOnce({ access_token: accessToken('t2') })
    grantCancel.mockRejectedValueOnce(new Error('not_found'))

    await cache.get('accessToken')
    jest.advanceTimersByTime(601_000)

    await expect(cache.get('accessToken')).resolves.toBe('t2')
  })
})
