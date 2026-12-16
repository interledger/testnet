import { isValidElement, type ReactElement } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PASSKEY_NOT_STORED, type PasskeyResponse } from '@wallet/shared'
import { DialogContext, dialogInitialState } from '@/lib/context/dialog'
import { passkeyService } from '@/lib/api/passkey'
import {
  createPaymentPasskey,
  discardPasskey,
  isPaymentPasskeySupported
} from '@/utils/webauthn'
import { ErrorDialog } from '../dialogs/ErrorDialog'
import { SuccessDialog } from '../dialogs/SuccessDialog'
import { ConfirmationDialog } from '../dialogs/ConfirmationDialog'
import { Passkeys } from './Passkeys'

const replace = jest.fn()
jest.mock('next/router', () => ({
  useRouter: () => ({ replace, asPath: '/settings/passkeys' })
}))
// The real client pulls in `ky` (ESM only); every call is stubbed below.
jest.mock('@/lib/httpClient', () => ({ httpClient: {}, getError: jest.fn() }))
jest.mock('@/lib/context/onboarding', () => ({
  useOnboardingContext: () => ({
    stepIndex: 0,
    setStepIndex: jest.fn(),
    isUserFirstTime: false,
    isDevKeysOnboarding: false
  })
}))
jest.mock('@/utils/webauthn', () => ({
  createPaymentPasskey: jest.fn(),
  discardPasskey: jest.fn(),
  isPaymentPasskeySupported: jest.fn()
}))

const supportedMock = isPaymentPasskeySupported as jest.Mock
const createMock = createPaymentPasskey as jest.Mock
const discardMock = discardPasskey as jest.Mock

const options = {
  challenge: 'abc',
  rp: { id: 'wallet.example', name: 'Wallet' },
  user: { id: 'dXNlcg', name: 'a@b.c', displayName: 'A' },
  pubKeyCredParams: []
}
const credential = {
  id: 'cred-1',
  rawId: 'cred-1',
  type: 'public-key',
  clientExtensionResults: {},
  response: { clientDataJSON: 'x', attestationObject: 'y' }
}
const passkey: PasskeyResponse = {
  id: '6f1c2c4e-1b8f-4a4e-9d0c-1a2b3c4d5e6f',
  nickname: 'My laptop',
  transports: ['internal'],
  createdAt: '2026-12-14T10:00:00.000Z'
}

const dispatch = jest.fn()
/** The dialog element passed to the last `openDialog` call. */
const lastDialog = () => {
  const call = dispatch.mock.calls.findLast(([a]) => a.type === 'OPEN')
  return call?.[0].data.dialog as ReactElement | undefined
}

const renderPasskeys = async (passkeys: PasskeyResponse[] = []) => {
  render(
    <DialogContext.Provider value={{ state: dialogInitialState, dispatch }}>
      <Passkeys passkeys={passkeys} />
    </DialogContext.Provider>
  )
  // Let the browser support check settle before interacting.
  await act(() => Promise.resolve())
}

const submit = async (nickname = 'My phone') => {
  const button = screen.getByRole('button', { name: 'add passkey' })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.change(screen.getByLabelText(/passkey name/i), {
    target: { value: nickname }
  })
  fireEvent.click(button)
}

describe('Passkeys', () => {
  beforeEach(() => {
    supportedMock.mockResolvedValue(true)
    jest.spyOn(passkeyService, 'registrationOptions').mockResolvedValue({
      success: true,
      message: '',
      result: options
    })
    jest.spyOn(passkeyService, 'verifyRegistration').mockResolvedValue({
      success: true,
      message: '',
      result: passkey
    })
    jest
      .spyOn(passkeyService, 'remove')
      .mockResolvedValue({ success: true, message: '' })
  })

  afterEach(() => {
    jest.clearAllMocks()
    jest.restoreAllMocks()
  })

  it('does not offer registration without Secure Payment Confirmation', async () => {
    supportedMock.mockResolvedValue(false)
    await renderPasskeys()

    expect(
      await screen.findByText(/does not support passkeys for payments/i)
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'add passkey' })).toBeNull()
  })

  it('lists passkeys', async () => {
    await renderPasskeys([passkey])
    expect(screen.getByText('My laptop')).toBeInTheDocument()
    expect(screen.queryByText(/no passkeys yet/i)).toBeNull()
  })

  it('registers a passkey', async () => {
    createMock.mockResolvedValue(credential)
    await renderPasskeys()

    await submit()

    await waitFor(() =>
      expect(passkeyService.verifyRegistration).toHaveBeenCalledWith({
        nickname: 'My phone',
        response: credential
      })
    )
    expect(createMock).toHaveBeenCalledWith(options)
    await waitFor(() => expect(lastDialog()?.type).toBe(SuccessDialog))
    expect(discardMock).not.toHaveBeenCalled()

    lastDialog()!.props.onClose()
    expect(replace).toHaveBeenCalledWith('/settings/passkeys')
  })

  it('removes the passkey from the device when the server kept nothing', async () => {
    createMock.mockResolvedValue(credential)
    jest.spyOn(passkeyService, 'verifyRegistration').mockResolvedValue({
      success: false,
      message: 'Passkey registration could not be verified.',
      errors: { credential: PASSKEY_NOT_STORED }
    } as never)
    await renderPasskeys()

    await submit()

    await waitFor(() => expect(lastDialog()?.type).toBe(ErrorDialog))
    expect(lastDialog()!.props.content).toBe(
      'Passkey registration could not be verified.'
    )
    expect(discardMock).toHaveBeenCalledWith('wallet.example', 'cred-1')
  })

  it.each([
    ['a failure that may have left it registered', undefined],
    ['a duplicate', { nickname: 'taken' }]
  ])('keeps the passkey on the device after %s', async (_, errors) => {
    createMock.mockResolvedValue(credential)
    jest.spyOn(passkeyService, 'verifyRegistration').mockResolvedValue({
      success: false,
      message: 'We could not register your passkey.',
      errors
    } as never)
    await renderPasskeys()

    await submit()

    await waitFor(() => expect(lastDialog()?.type).toBe(ErrorDialog))
    expect(discardMock).not.toHaveBeenCalled()
  })

  it('shows the error when registration cannot start', async () => {
    jest.spyOn(passkeyService, 'registrationOptions').mockResolvedValue({
      success: false,
      message: 'We could not start the passkey registration.'
    })
    await renderPasskeys()

    await submit()

    await waitFor(() => expect(lastDialog()?.type).toBe(ErrorDialog))
    expect(createMock).not.toHaveBeenCalled()
  })

  it('stays quiet when the user dismisses the browser prompt', async () => {
    createMock.mockRejectedValue(new DOMException('no', 'NotAllowedError'))
    await renderPasskeys()

    await submit()

    await waitFor(() => expect(createMock).toHaveBeenCalled())
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'add passkey' })
      ).not.toHaveAttribute('aria-busy', 'true')
    )
    expect(lastDialog()).toBeUndefined()
    expect(passkeyService.verifyRegistration).not.toHaveBeenCalled()
  })

  it('reports a passkey that already exists on the device', async () => {
    createMock.mockRejectedValue(new DOMException('dup', 'InvalidStateError'))
    await renderPasskeys()

    await submit()

    await waitFor(() =>
      expect(lastDialog()?.props.content).toBe(
        'This device already has a passkey registered.'
      )
    )
  })

  it('rejects a too short name without calling the backend', async () => {
    await renderPasskeys()

    await submit('ab')

    expect(
      await screen.findByText('Name must be at least 3 characters long')
    ).toBeInTheDocument()
    expect(passkeyService.registrationOptions).not.toHaveBeenCalled()
  })

  it('removes a passkey after confirmation', async () => {
    await renderPasskeys([passkey])

    fireEvent.click(screen.getByText('My laptop'))
    fireEvent.click(
      await screen.findByRole('button', { name: 'remove passkey My laptop' })
    )

    const dialog = lastDialog()!
    expect(isValidElement(dialog) && dialog.type).toBe(ConfirmationDialog)
    await dialog.props.onConfirm()

    expect(passkeyService.remove).toHaveBeenCalledWith(passkey.id)
    expect(replace).toHaveBeenCalledWith('/settings/passkeys')
  })
})
