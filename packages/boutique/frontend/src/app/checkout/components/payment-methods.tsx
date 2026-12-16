import {
  ApplePayMark,
  GooglePayMark,
  OpenPaymentsMark
} from '@/components/icons.tsx'
import { Form } from '@/components/ui/form/form.tsx'
import { InputField } from '@/components/ui/form/input-field.tsx'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from '@/components/ui/tabs.tsx'
import { useZodForm } from '@/hooks/use-zod-form.ts'
import { PasskeyPayButton, PayButton } from './pay-button.tsx'
import { useLocation, useNavigate } from 'react-router-dom'
import { useState } from 'react'
import { Summary } from './order-summary.tsx'
import {
  createOrderSchema,
  InteractionMethod,
  useCreateOrderMutation
} from '@/hooks/use-create-order-mutation.ts'
import { useFinishSpcMutation } from '@/hooks/use-finish-spc-mutation.ts'
import { runSpc, SpcAssertion, SpcPaymentParameters } from '@/lib/spc.ts'
import { getObjectKeys } from '@/lib/utils.ts'
import { resetCart } from '@/lib/stores/cart-store.ts'

export const PaymentMethods = () => {
  return (
    <Tabs className="py-4 sm:px-6 lg:px-0">
      <h2 className="mb-4 block font-['DejaVuSansMonoBold']">
        Select payment method
      </h2>
      <TabsList>
        <TabsTrigger
          value="open-payments"
          className="space-x-2 hover:underline dark:hover:no-underline dark:hover:border-pink-neon"
        >
          <OpenPaymentsMark width={120} height={40} />
        </TabsTrigger>
        <TabsTrigger
          value="open-payments"
          className="space-x-2 hover:underline dark:hover:no-underline"
          disabled
        >
          <ApplePayMark width={80} height={40} />
        </TabsTrigger>
        <TabsTrigger
          value="open-payments"
          className="space-x-2 hover:underline dark:hover:no-underline"
          disabled
        >
          <GooglePayMark width={120} height={40} />
        </TabsTrigger>
      </TabsList>
      <TabsContent value="open-payments">
        <OpenPaymentsForm />
      </TabsContent>
    </Tabs>
  )
}

const OpenPaymentsForm = () => {
  const location = useLocation()
  const navigate = useNavigate()
  const { items } = JSON.parse(location.state) as Summary
  const [isConfirming, setIsConfirming] = useState(false)
  const [isLeaving, setIsLeaving] = useState(false)
  const form = useZodForm({
    schema: createOrderSchema
  })

  const redirectToWallet = (redirectUrl?: string) => {
    if (!redirectUrl) {
      setIsConfirming(false)
      form.setError('root', {
        message:
          'Your wallet only supports passkey payments, which this browser cannot complete.'
      })
      return
    }
    setIsLeaving(true)
    resetCart()
    window.location.href = redirectUrl
  }

  const { mutateAsync: finishSpc } = useFinishSpcMutation()

  const confirmWithPasskey = async (
    orderId: string,
    spc: SpcPaymentParameters,
    redirectUrl?: string
  ) => {
    setIsConfirming(true)
    let assertion: SpcAssertion
    try {
      assertion = await runSpc(spc)
    } catch (err) {
      console.warn('Secure Payment Confirmation did not complete.', err)
      redirectToWallet(redirectUrl)
      return
    }

    const confirmationUrl = `/checkout/confirmation?orderId=${orderId}&interaction=spc`
    try {
      await finishSpc({ orderId, spc: assertion })
    } catch (err) {
      // A failed request does not mean the payment failed: the outgoing
      // payment may exist even if the response was lost. Retrying here would
      // create a second order, so show the original order's outcome, which
      // the confirmation page polls for, instead.
      console.warn('Could not confirm the passkey payment.', err)
      navigate(confirmationUrl)
      return
    }
    resetCart()
    navigate(confirmationUrl)
  }

  const { mutate, isPending } = useCreateOrderMutation({
    onSuccess: function ({ result }, { interaction }) {
      if (interaction === 'spc' && result.spc) {
        void confirmWithPasskey(result.orderId, result.spc, result.redirectUrl)
        return
      }
      redirectToWallet(result.redirectUrl)
    },
    onError: function ({ message, errors }) {
      if (errors) {
        getObjectKeys(errors).map((field) =>
          form.setError(field, {
            message: errors[field]
          })
        )
      } else {
        form.setError('root', { message })
      }
    }
  })

  const submit =
    (interaction: InteractionMethod) =>
    ({ walletAddressUrl }: { walletAddressUrl: string }) =>
      mutate({
        walletAddressUrl,
        interaction,
        products: items.map((item) => ({
          productId: item.id,
          quantity: item.quantity
        }))
      })

  return (
    <Form
      form={form}
      disabled={
        form.formState.isSubmitting || isPending || isConfirming || isLeaving
      }
      onSubmit={form.handleSubmit(submit('redirect'))}
      className="relative my-5 items-center justify-between border-t border-green dark:border-pink-neon pt-6"
    >
      <InputField
        label="Wallet Address"
        {...form.register('walletAddressUrl')}
      />
      <PayButton className="mt-5 w-full" />
      <PasskeyPayButton
        className="mt-3 w-full"
        onClick={form.handleSubmit(submit('spc'))}
      />
    </Form>
  )
}
