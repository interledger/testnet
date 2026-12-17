import { toFetchableUrl } from '@/utils/helpers'

describe('toFetchableUrl', () => {
  it.each([
    ['development', 'https://ilp.testnet.test', '/alice', 'http:'],
    ['development', 'https://rhyza.localhost:7443', '/alice', 'https:'],
    ['production', 'https://ilp.testnet.test', '/alice', 'https:']
  ])('in %s, fetches %s%s over %s', (NODE_ENV, host, path, protocol) => {
    const url = toFetchableUrl(host + path, {
      NODE_ENV,
      OPEN_PAYMENTS_HOST: host
    })
    expect(new URL(url).protocol).toBe(protocol)
  })

  it('leaves other providers alone in development', () => {
    expect(
      toFetchableUrl('https://remote.test/bob', {
        NODE_ENV: 'development',
        OPEN_PAYMENTS_HOST: 'https://ilp.testnet.test'
      })
    ).toBe('https://remote.test/bob')
  })
})
