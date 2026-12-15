import type { Env } from '@/config/env'
import { getFrontendOrigins, normalizeHost } from '@/utils/hosts'

export interface WebAuthnConfig {
  rpId: string
  rpName: string
  origins: string[]
}

/**
 * The RP ID is the wallet's bare domain. Passkeys are created with the SPC
 * `payment` extension, so any merchant origin can later use them by passing
 * this `rpId` to `PaymentRequest`; the merchant's domain never matters here.
 * `origins` is only used to verify *registration* (first-party, on the wallet
 * frontend) and must not be used to verify payment assertions.
 */
export const getWebAuthnConfig = (
  env: Pick<
    Env,
    | 'WEBAUTHN_RP_ID'
    | 'WEBAUTHN_RP_NAME'
    | 'WEBAUTHN_ORIGINS'
    | 'RAFIKI_MONEY_FRONTEND_HOST'
  >
): WebAuthnConfig => ({
  rpId: normalizeHost(
    env.WEBAUTHN_RP_ID?.trim() || env.RAFIKI_MONEY_FRONTEND_HOST
  ),
  rpName: env.WEBAUTHN_RP_NAME,
  origins: env.WEBAUTHN_ORIGINS?.trim()
    ? env.WEBAUTHN_ORIGINS.split(',')
        .map((o) => o.trim())
        .filter(Boolean)
    : getFrontendOrigins(env.RAFIKI_MONEY_FRONTEND_HOST)
})
