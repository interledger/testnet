import {
  base64UrlToBuffer,
  bufferToBase64Url,
  createPaymentPasskey,
  discardPasskey,
  isPaymentPasskeySupported,
  isSecurePaymentConfirmationSupported
} from './webauthn'

const setGlobal = (name: string, value: unknown) =>
  Object.defineProperty(window, name, {
    value,
    configurable: true,
    writable: true
  })

const options = {
  challenge: 'AQID',
  rp: { id: 'wallet.example', name: 'Wallet' },
  user: { id: 'dXNlcg', name: 'a@b.c', displayName: 'A' },
  pubKeyCredParams: [{ type: 'public-key' as const, alg: -7 }],
  excludeCredentials: [
    { id: 'BAU', type: 'public-key' as const, transports: ['internal'] }
  ],
  authenticatorSelection: { residentKey: 'required' },
  attestation: 'none'
}

const bytes = (...b: number[]) => new Uint8Array(b).buffer

describe('webauthn utils', () => {
  afterEach(() => {
    setGlobal('PaymentRequest', undefined)
    setGlobal('PublicKeyCredential', undefined)
    jest.restoreAllMocks()
  })

  describe('base64url', () => {
    it('round-trips bytes, including ones that need padding and URL-safe chars', () => {
      for (const input of [[], [1], [1, 2], [251, 255, 191], [0, 1, 2, 3]]) {
        const encoded = bufferToBase64Url(bytes(...input))
        expect(encoded).not.toMatch(/[+/=]/)
        expect([...new Uint8Array(base64UrlToBuffer(encoded))]).toEqual(input)
      }
    })

    it('encodes to the base64url alphabet', () => {
      expect(bufferToBase64Url(bytes(251, 255, 191))).toBe('-_-_')
    })
  })

  describe('isSecurePaymentConfirmationSupported', () => {
    it('is false without the Payment Request API', async () => {
      expect(await isSecurePaymentConfirmationSupported()).toBe(false)
    })

    it('uses isSecurePaymentConfirmationAvailable when present', async () => {
      const Request = Object.assign(jest.fn(), {
        isSecurePaymentConfirmationAvailable: jest.fn().mockResolvedValue(true)
      })
      setGlobal('PaymentRequest', Request)

      expect(await isSecurePaymentConfirmationSupported()).toBe(true)
      expect(Request).not.toHaveBeenCalled()
    })

    it.each([true, false])(
      'falls back to probing canMakePayment (%s)',
      async (canMakePayment) => {
        const Request = jest.fn().mockImplementation(() => ({
          canMakePayment: jest.fn().mockResolvedValue(canMakePayment)
        }))
        setGlobal('PaymentRequest', Request)

        expect(await isSecurePaymentConfirmationSupported()).toBe(
          canMakePayment
        )
        expect(Request.mock.calls[0][0][0].supportedMethods).toBe(
          'secure-payment-confirmation'
        )
      }
    )

    it('is false when the probe throws', async () => {
      setGlobal(
        'PaymentRequest',
        jest.fn().mockImplementation(() => {
          throw new TypeError('unsupported method')
        })
      )
      expect(await isSecurePaymentConfirmationSupported()).toBe(false)
    })
  })

  describe('isPaymentPasskeySupported', () => {
    const setup = (platform: boolean, spc: boolean) => {
      setGlobal('PublicKeyCredential', {
        isUserVerifyingPlatformAuthenticatorAvailable: jest
          .fn()
          .mockResolvedValue(platform)
      })
      setGlobal(
        'PaymentRequest',
        Object.assign(jest.fn(), {
          isSecurePaymentConfirmationAvailable: jest.fn().mockResolvedValue(spc)
        })
      )
    }

    it.each([
      [true, true, true],
      [true, false, false],
      [false, true, false]
    ])('platform=%s spc=%s -> %s', async (platform, spc, expected) => {
      setup(platform, spc)
      expect(await isPaymentPasskeySupported()).toBe(expected)
    })

    it('is false without WebAuthn', async () => {
      expect(await isPaymentPasskeySupported()).toBe(false)
    })
  })

  describe('createPaymentPasskey', () => {
    const credential = {
      id: 'Y3JlZA',
      rawId: bytes(99, 114, 101, 100),
      authenticatorAttachment: 'platform',
      getClientExtensionResults: () => ({ credProps: { rk: true } }),
      response: {
        clientDataJSON: bytes(1),
        attestationObject: bytes(2),
        getTransports: () => ['internal']
      }
    }

    const mockCreate = (value: unknown) => {
      const create = jest.fn().mockResolvedValue(value)
      Object.defineProperty(navigator, 'credentials', {
        value: { create },
        configurable: true
      })
      return create
    }

    it('decodes options, requests the payment extension and encodes the result', async () => {
      const create = mockCreate(credential)

      const result = await createPaymentPasskey(options)

      const { publicKey } = create.mock.calls[0][0]
      expect([...new Uint8Array(publicKey.challenge)]).toEqual([1, 2, 3])
      // 'user' in ASCII
      expect([...new Uint8Array(publicKey.user.id)]).toEqual([
        117, 115, 101, 114
      ])
      expect([...new Uint8Array(publicKey.excludeCredentials[0].id)]).toEqual([
        4, 5
      ])
      expect(publicKey.extensions).toEqual({ payment: { isPayment: true } })

      expect(result).toEqual({
        id: 'Y3JlZA',
        rawId: 'Y3JlZA',
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: { credProps: { rk: true } },
        response: {
          clientDataJSON: 'AQ',
          attestationObject: 'Ag',
          transports: ['internal']
        }
      })
    })

    it('throws when no credential is returned', async () => {
      mockCreate(null)
      await expect(createPaymentPasskey(options)).rejects.toThrow(
        'No credential was created.'
      )
    })
  })

  describe('discardPasskey', () => {
    it('signals the unknown credential when supported', async () => {
      const signalUnknownCredential = jest.fn().mockResolvedValue(undefined)
      setGlobal('PublicKeyCredential', { signalUnknownCredential })

      await discardPasskey('wallet.example', 'Y3JlZA')

      expect(signalUnknownCredential).toHaveBeenCalledWith({
        rpId: 'wallet.example',
        credentialId: 'Y3JlZA'
      })
    })

    it('does nothing without the Signal API', async () => {
      setGlobal('PublicKeyCredential', {})
      await expect(discardPasskey('a', 'b')).resolves.toBeUndefined()
    })

    it('swallows errors from the browser', async () => {
      setGlobal('PublicKeyCredential', {
        signalUnknownCredential: jest.fn().mockRejectedValue(new Error('x'))
      })
      await expect(discardPasskey('a', 'b')).resolves.toBeUndefined()
    })
  })
})
