// Secure Payment Confirmation (SPC) helpers for the Open Payments `spc`
// interaction. The wallet's auth server returns the payment parameters; the
// customer confirms with a passkey registered at their wallet (the WebAuthn
// relying party) in a browser dialog on this page, and the resulting
// assertion is sent back to the AS through the Boutique backend.

export interface SpcPaymentParameters {
  challenge: string
  rpId: string
  credentialIds: string[]
  instrument: { displayName: string; icon: string }
  payeeName?: string
  payeeOrigin: string
  total: { currency: string; value: string }
  timeout?: number
}

export interface SpcAssertion {
  id: string
  rawId?: string
  type?: string
  authenticatorAttachment?: string | null
  clientExtensionResults?: Record<string, unknown>
  response: {
    clientDataJSON: string
    authenticatorData: string
    signature: string
    userHandle?: string | null
  }
}

export class SpcUnavailableError extends Error {
  public readonly cause?: unknown

  constructor(message: string, options?: { cause?: unknown }) {
    super(message)
    this.name = 'SpcUnavailableError'
    this.cause = options?.cause
  }
}

export const base64UrlToBuffer = (value: string): ArrayBuffer => {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

export const bufferToBase64Url = (buffer: ArrayBuffer): string => {
  let binary = ''
  new Uint8Array(buffer).forEach((b) => (binary += String.fromCharCode(b)))
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

type SpcPaymentRequest = typeof PaymentRequest & {
  isSecurePaymentConfirmationAvailable?: () => Promise<boolean>
}

const SPC_METHOD = 'secure-payment-confirmation'

export const isSpcSupported = async (): Promise<boolean> => {
  if (typeof window === 'undefined' || !window.PaymentRequest) return false
  const Request = window.PaymentRequest as SpcPaymentRequest
  if (typeof Request.isSecurePaymentConfirmationAvailable === 'function') {
    try {
      return await Request.isSecurePaymentConfirmationAvailable()
    } catch {
      return false
    }
  }
  return true
}

type AssertionResponse = AuthenticatorAssertionResponse & {
  userHandle: ArrayBuffer | null
}

type SerializablePublicKeyCredential = PublicKeyCredential & {
  toJSON?: () => SpcAssertion
}

const serializeCredential = (
  credential: SerializablePublicKeyCredential
): SpcAssertion => {
  if (typeof credential.toJSON === 'function') return credential.toJSON()

  const response = credential.response as AssertionResponse
  return {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment,
    clientExtensionResults: { ...credential.getClientExtensionResults() },
    response: {
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      authenticatorData: bufferToBase64Url(response.authenticatorData),
      signature: bufferToBase64Url(response.signature),
      userHandle: response.userHandle
        ? bufferToBase64Url(response.userHandle)
        : null
    }
  }
}

/**
 * Runs the SPC flow with the parameters the AS returned, as described in the
 * Open Payments `spc-payment-parameters` schema, and returns the passkey
 * assertion to send in the grant continuation request.
 *
 * Throws `SpcUnavailableError` if the browser cannot run SPC with these
 * parameters or the customer dismissed the dialog; the caller then falls back
 * to the redirect interaction of the same grant.
 */
export const runSpc = async (
  params: SpcPaymentParameters
): Promise<SpcAssertion> => {
  if (!(await isSpcSupported())) {
    throw new SpcUnavailableError('SPC is not supported by this browser.')
  }

  let request: PaymentRequest
  try {
    request = new PaymentRequest(
      [
        {
          supportedMethods: SPC_METHOD,
          data: {
            challenge: base64UrlToBuffer(params.challenge),
            rpId: params.rpId,
            credentialIds: params.credentialIds.map(base64UrlToBuffer),
            instrument: params.instrument,
            ...(params.payeeName ? { payeeName: params.payeeName } : {}),
            payeeOrigin: params.payeeOrigin,
            ...(params.timeout !== undefined ? { timeout: params.timeout } : {})
          }
        }
      ],
      { total: { label: 'Total', amount: params.total } }
    )
  } catch (err) {
    throw new SpcUnavailableError('Invalid SPC parameters.', { cause: err })
  }

  try {
    if (!(await request.canMakePayment())) {
      throw new SpcUnavailableError('SPC cannot be used for this payment.')
    }
  } catch (err) {
    if (err instanceof SpcUnavailableError) throw err
    throw new SpcUnavailableError('SPC availability check failed.', {
      cause: err
    })
  }

  let response: PaymentResponse
  try {
    response = await request.show()
  } catch (err) {
    // NotAllowedError: dismissed, timed out or no matching passkey on this
    // device. AbortError / NotSupportedError: the browser could not run it.
    throw new SpcUnavailableError('SPC was not completed.', { cause: err })
  }

  try {
    return serializeCredential(
      response.details as SerializablePublicKeyCredential
    )
  } finally {
    // The payment is only accepted once the AS verifies the assertion, which
    // happens after this dialog closes.
    await response.complete('unknown').catch(() => {})
  }
}
