import { useEffect, useState } from 'react'
import { useRouter } from 'next/router'
import { PASSKEY_NOT_STORED, type PasskeyResponse } from '@wallet/shared'
import {
  Disclosure,
  DisclosureButton,
  DisclosurePanel,
  Transition
} from '@headlessui/react'
import { Button } from '@/ui/Button'
import { CopyButton } from '@/ui/CopyButton'
import { Chevron } from '../icons/Chevron'
import { Form } from '@/ui/forms/Form'
import { Input } from '@/ui/forms/Input'
import { useZodForm } from '@/lib/hooks/useZodForm'
import { useDialog } from '@/lib/hooks/useDialog'
import { passkeyNicknameSchema, passkeyService } from '@/lib/api/passkey'
import {
  createPaymentPasskey,
  discardPasskey,
  isPaymentPasskeySupported
} from '@/utils/webauthn'
import { formatDate } from '@/utils/helpers'
import { ErrorDialog } from '../dialogs/ErrorDialog'
import { SuccessDialog } from '../dialogs/SuccessDialog'
import { ConfirmationDialog } from '../dialogs/ConfirmationDialog'

type PasskeysProps = {
  passkeys: PasskeyResponse[]
}

export const Passkeys = ({ passkeys }: PasskeysProps) => {
  const [supported, setSupported] = useState<boolean | null>(null)
  const [openDialog, closeDialog] = useDialog()
  const router = useRouter()
  const form = useZodForm({ schema: passkeyNicknameSchema })

  useEffect(() => {
    isPaymentPasskeySupported().then(setSupported)
  }, [])

  const showError = (content: string) =>
    openDialog(<ErrorDialog onClose={closeDialog} content={content} />)

  const addPasskey = async ({ nickname }: { nickname: string }) => {
    const options = await passkeyService.registrationOptions()
    if (!options.success || !options.result) {
      showError(options.message)
      return
    }

    let credential
    try {
      credential = await createPaymentPasskey(options.result)
    } catch (e) {
      // The user dismissed the browser prompt: nothing to report.
      if (e instanceof DOMException && e.name === 'NotAllowedError') return
      if (e instanceof DOMException && e.name === 'InvalidStateError') {
        showError('This device already has a passkey registered.')
        return
      }
      console.error('Passkey creation failed', e)
      const detail = e instanceof Error ? ` (${e.name}: ${e.message})` : ''
      showError(`We could not create a passkey on this device.${detail}`)
      return
    }

    const response = await passkeyService.verifyRegistration({
      nickname,
      response: credential
    })
    if (!response.success) {
      // Remove it from the device only if the wallet confirms it kept nothing.
      // Any other failure, a timeout included, may leave it registered, and
      // the device must keep it so the user can still use or remove it.
      const errors = response.errors as Record<string, string> | undefined
      if (errors?.credential === PASSKEY_NOT_STORED && options.result.rp.id) {
        await discardPasskey(options.result.rp.id, credential.id)
      }
      showError(response.message)
      return
    }

    form.reset()
    openDialog(
      <SuccessDialog
        title="Success"
        content="Your passkey was registered."
        onClose={() => {
          closeDialog()
          router.replace(router.asPath)
        }}
      />
    )
  }

  const removePasskey = async (id: string) => {
    const response = await passkeyService.remove(id)
    if (!response.success) {
      showError(response.message)
      return
    }
    router.replace(router.asPath)
  }

  return (
    <div className="space-y-8">
      <div>
        <h3 className="mb-5 text-lg text-green dark:text-teal-neon">
          Add a passkey
        </h3>
        {supported === false ? (
          <p className="text-center font-semibold text-pink-dark dark:text-pink-neon">
            This browser or device does not support passkeys for payments
            (Secure Payment Confirmation). Try a different browser or device.
          </p>
        ) : (
          <Form form={form} onSubmit={addPasskey}>
            <Input
              required
              label="Passkey name"
              placeholder="e.g. My laptop"
              error={form.formState.errors.nickname?.message}
              {...form.register('nickname')}
            />
            <Button
              type="submit"
              aria-label="add passkey"
              className="w-full"
              disabled={supported === null}
              loading={form.formState.isSubmitting}
            >
              Add passkey
            </Button>
          </Form>
        )}
      </div>

      <div>
        <h3 className="mb-5 text-lg text-green dark:text-teal-neon">
          Your passkeys
        </h3>
        {passkeys.length === 0 ? (
          <p className="text-green dark:text-teal-neon">
            You have no passkeys yet.
          </p>
        ) : (
          <dl className="space-y-4">
            {passkeys.map((passkey) => (
              <Disclosure as="div" key={passkey.id}>
                {({ open }) => (
                  <>
                    <dt>
                      <DisclosureButton className="flex w-full justify-between rounded-md border border-purple-bright px-2 dark:border-green-neon">
                        <div className="flex flex-col py-1 text-left">
                          <span className="font-semibold leading-5 text-purple-bright dark:text-green-neon">
                            {passkey.nickname}
                          </span>
                          <span className="text-xs text-purple-bright dark:text-green-neon">
                            Created{' '}
                            {formatDate({
                              date: passkey.createdAt.toString(),
                              time: false,
                              month: 'long'
                            })}
                          </span>
                        </div>
                        <span className="ml-6 mt-1 flex items-center">
                          <Chevron
                            className="mt-2 h-5 w-5 text-purple-bright transition-transform duration-300 dark:text-green-neon"
                            direction={open ? 'down' : 'right'}
                          />
                        </span>
                      </DisclosureButton>
                    </dt>
                    <Transition
                      enter="transition-all ease-in-out duration-300"
                      enterFrom="transform max-h-0"
                      enterTo="transform max-h-screen"
                      leave="transition-all ease-in-out duration-300"
                      leaveFrom="transform max-h-screen"
                      leaveTo="transform max-h-0"
                    >
                      <DisclosurePanel as="dd" className="m-4 px-2">
                        <div className="flex flex-col justify-between">
                          <p className="font-semibold">Passkey ID</p>
                          <div className="flex items-center justify-between">
                            <span className="font-extralight">
                              {passkey.id}
                            </span>
                            <CopyButton
                              aria-label="copy passkey id"
                              className="h-7 w-7"
                              value={passkey.id}
                            />
                          </div>
                        </div>
                        <Button
                          intent="outline"
                          size="sm"
                          aria-label={`remove passkey ${passkey.nickname}`}
                          className="mt-2"
                          onClick={() =>
                            openDialog(
                              <ConfirmationDialog
                                confirmText="Remove passkey"
                                message="This passkey will no longer be usable for payments. Continue with caution."
                                onConfirm={() => removePasskey(passkey.id)}
                                onClose={closeDialog}
                              />
                            )
                          }
                        >
                          Remove {passkey.nickname}
                        </Button>
                      </DisclosurePanel>
                    </Transition>
                  </>
                )}
              </Disclosure>
            ))}
          </dl>
        )}
      </div>
    </div>
  )
}
