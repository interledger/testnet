import { toFetchableUrl } from '@/utils/helpers'

describe('toFetchableUrl', () => {
  const own = 'https://ilp.testnet.test'

  it.each([
    ['development', `${own}/alice`, 'http://ilp.testnet.test/alice'],
    ['development', 'https://remote.test/bob', 'https://remote.test/bob'],
    ['production', `${own}/alice`, `${own}/alice`]
  ])('in %s, fetches %s at %s', (NODE_ENV, url, expected) => {
    expect(toFetchableUrl(url, { NODE_ENV, OPEN_PAYMENTS_HOST: own })).toBe(
      expected
    )
  })
})
