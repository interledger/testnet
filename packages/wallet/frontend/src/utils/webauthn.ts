export type RegistrationResponseJSON = {
  id: string
  rawId: string
  type: 'public-key'
  authenticatorAttachment?: string
  clientExtensionResults: Record<string, unknown>
  response: {
    clientDataJSON: string
    attestationObject: string
    transports?: string[]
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

/**
 * Whether the browser supports Secure Payment Confirmation. Browsers without
 * it silently ignore the `payment` extension and would create a passkey that
 * cannot be used to pay, so registration must not be offered there.
 */
export const isSecurePaymentConfirmationSupported =
  async (): Promise<boolean> => {
    if (typeof window === 'undefined' || !window.PaymentRequest) return false
    const Request = window.PaymentRequest as SpcPaymentRequest
    try {
      if (typeof Request.isSecurePaymentConfirmationAvailable === 'function') {
        return await Request.isSecurePaymentConfirmationAvailable()
      }
      // Probe with dummy data. Nothing is shown to the user.
      const request = new Request(
        [
          {
            supportedMethods: 'secure-payment-confirmation',
            data: {
              rpId: 'rp.example',
              credentialIds: [new Uint8Array(1)],
              challenge: new Uint8Array(1),
              instrument: {
                displayName: ' ',
                icon: 'https://rp.example/icon.png'
              },
              payeeOrigin: 'https://non-existent.example'
            }
          }
        ],
        { total: { label: 'Total', amount: { currency: 'USD', value: '0' } } }
      )
      return await request.canMakePayment()
    } catch {
      return false
    }
  }

/** Whether this device can create a passkey usable for payments. */
export const isPaymentPasskeySupported = async (): Promise<boolean> => {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) return false
  try {
    const [platform, spc] = await Promise.all([
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
      isSecurePaymentConfirmationSupported()
    ])
    return platform && spc
  } catch {
    return false
  }
}

type SignalingPublicKeyCredential = typeof PublicKeyCredential & {
  signalUnknownCredential?: (options: {
    rpId: string
    credentialId: string
  }) => Promise<void>
}

/**
 * Asks the browser to delete a passkey the wallet did not store (e.g. its
 * verification failed), so it does not linger in the user's password manager.
 * Best effort: only some browsers implement the WebAuthn Signal API.
 */
export const discardPasskey = async (
  rpId: string,
  credentialId: string
): Promise<void> => {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) return
  const Credential = window.PublicKeyCredential as SignalingPublicKeyCredential
  if (typeof Credential.signalUnknownCredential !== 'function') return
  try {
    await Credential.signalUnknownCredential({ rpId, credentialId })
  } catch {
    // Nothing more we can do; the server never stored it.
  }
}

export type RegistrationOptions = {
  challenge: string
  rp: { id?: string; name: string }
  user: { id: string; name: string; displayName: string }
  pubKeyCredParams: { type: 'public-key'; alg: number }[]
  timeout?: number
  excludeCredentials?: {
    id: string
    type: 'public-key'
    transports?: string[]
  }[]
  authenticatorSelection?: Record<string, unknown>
  attestation?: string
}

/**
 * Creates a passkey flagged for Secure Payment Confirmation, so that any
 * merchant origin can later use it by passing this RP ID to PaymentRequest.
 */
export const createPaymentPasskey = async (
  options: RegistrationOptions
): Promise<RegistrationResponseJSON> => {
  const credential = (await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: base64UrlToBuffer(options.challenge),
      user: { ...options.user, id: base64UrlToBuffer(options.user.id) },
      excludeCredentials: options.excludeCredentials?.map((c) => ({
        ...c,
        id: base64UrlToBuffer(c.id),
        transports: c.transports as AuthenticatorTransport[] | undefined
      })),
      authenticatorSelection:
        options.authenticatorSelection as AuthenticatorSelectionCriteria,
      attestation: options.attestation as AttestationConveyancePreference,
      extensions: {
        payment: { isPayment: true }
      } as AuthenticationExtensionsClientInputs
    }
  })) as PublicKeyCredential | null

  if (!credential) throw new Error('No credential was created.')

  const response = credential.response as AuthenticatorAttestationResponse

  return {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    type: 'public-key',
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults() as Record<
      string,
      unknown
    >,
    response: {
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      attestationObject: bufferToBase64Url(response.attestationObject),
      transports: response.getTransports?.()
    }
  }
}
