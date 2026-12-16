import { getCorsOrigins } from '@/passkey/config'
import { getFrontendOrigins } from '@/utils/hosts'

describe('getCorsOrigins', () => {
  const frontendHost = 'wallet.example.com'

  it('is the frontend origins when no WebAuthn origins are set', () => {
    expect(
      getCorsOrigins({
        RAFIKI_MONEY_FRONTEND_HOST: frontendHost,
        WEBAUTHN_RP_NAME: 'Wallet'
      })
    ).toEqual(getFrontendOrigins(frontendHost))
  })

  it('adds the origins passkeys may be registered from', () => {
    const origins = getCorsOrigins({
      RAFIKI_MONEY_FRONTEND_HOST: frontendHost,
      WEBAUTHN_RP_NAME: 'Wallet',
      WEBAUTHN_ORIGINS: `https://${frontendHost}, https://${frontendHost}:4443`
    })

    expect(origins).toEqual(
      expect.arrayContaining([
        ...getFrontendOrigins(frontendHost),
        `https://${frontendHost}:4443`
      ])
    )
    // No duplicates when the lists overlap.
    expect(new Set(origins).size).toBe(origins.length)
  })
})
