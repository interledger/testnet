import { PendingGrant } from '@interledger/open-payments'
import { z } from 'zod'
import { spcAssertionSchema } from '@boutique/shared'

// Secure Payment Confirmation (SPC) types from the Open Payments auth server
// spec (`spc-payment-parameters`, `spc-assertion`). The
// `@interledger/open-payments` client used here predates SPC, so these are
// declared locally until the client ships them.

export type InteractionMethod = 'redirect' | 'spc'

export interface SpcPaymentParameters {
  /** Base64url-encoded challenge, unique to this grant. */
  challenge: string
  rpId: string
  /** Base64url-encoded IDs of the RO's payment passkeys. */
  credentialIds: string[]
  instrument: {
    displayName: string
    icon: string
  }
  payeeName?: string
  payeeOrigin: string
  total: {
    currency: string
    value: string
  }
  timeout?: number
}

export type SpcAssertion = z.infer<typeof spcAssertionSchema>

// An AS that offers SPC returns `spc` instead of `redirect`, and may omit
// `finish`.
export type PendingGrantWithSpc = Omit<PendingGrant, 'interact'> & {
  interact: Omit<PendingGrant['interact'], 'redirect' | 'finish'> & {
    redirect?: string
    finish?: string
    spc?: SpcPaymentParameters
  }
}
