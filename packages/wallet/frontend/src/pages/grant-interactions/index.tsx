import type {
  GetServerSideProps,
  InferGetServerSidePropsType
} from 'next/types'
import { z } from 'zod'
import { formatAmount, replaceWalletAddressProtocol } from '@/utils/helpers'
import { grantsService } from '@/lib/api/grants'
import { Button } from '@/ui/Button'
import Image from 'next/image'
import { useDialog } from '@/lib/hooks/useDialog'
import { ErrorDialog } from '@/components/dialogs/ErrorDialog'
import { useRouter } from 'next/router'
import { GrantResponse } from '@wallet/shared'
import { AUTH_HOST, FEATURES_ENABLED, THEME } from '@/utils/constants'
import { Logo, LogoWallet } from '@/ui/Logo'
import { useEffect, useRef } from 'react'

type GrantInteractionPageProps = InferGetServerSidePropsType<
  typeof getServerSideProps
>

const GrantInteractionPage = ({
  grant,
  grantId,
  clientName,
  grantWalletAddress
}: GrantInteractionPageProps) => {
  const [openDialog, closeDialog] = useDialog()
  const router = useRouter()
  const finishFormRef = useRef<HTMLFormElement>(null)
  const isPendingGrant = grant.state === 'PENDING'
  const client = clientName ? clientName : grant.client
  const imageName =
    THEME === 'dark' ? '/grants-dark.webp' : '/grants-light.webp'

  async function finalizeGrantRequest(action: string) {
    const response = await grantsService.finalizeInteraction({
      grantId: grantId,
      action: action
    })

    if (!response.success) {
      openDialog(
        <ErrorDialog onClose={() => closeDialog()} content={response.message} />
      )
      return
    }
    finishFormRef.current?.submit()
  }

  useEffect(() => {
    if (grantWalletAddress.length > 0) {
      setTimeout(() => {
        finalizeGrantRequest('accept')
      }, 5000)
    }
  })

  return isPendingGrant ? (
    <div className="col-span-full m-auto my-28 px-5 text-center md:px-0">
      <div className="max-w-xl rounded-xl border-2 border-pink-dark dark:border-teal-neon px-5 py-10 shadow-lg flex items-center flex-col">
        {FEATURES_ENABLED ? (
          <LogoWallet className="h-14 ml-5 mb-16"></LogoWallet>
        ) : (
          <Logo className="h-14 ml-5 mb-16" />
        )}
        <Image
          className="mx-auto object-cover"
          src={imageName}
          alt="Grants"
          quality={100}
          width={500}
          height={150}
        />
        <form
          ref={finishFormRef}
          method="POST"
          encType="text/plain"
          action={`${AUTH_HOST}/interaction/${grantId}/finish`}
          hidden
        />
        {grantWalletAddress.length > 0 ? (
          <>
            <div className="mt-20 text-base">
              <div>
                Confirmed {grantWalletAddress.join(', ')} ownership, redirecting
                you to <span className="font-semibold">{client}...</span>
              </div>
            </div>
            <div className="mx-auto mt-10 flex w-full max-w-xl justify-evenly">
              <Button
                intent="outline"
                aria-label="cancel"
                onClick={() => {
                  finalizeGrantRequest('reject')
                }}
              >
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="mt-20 text-base">
              {(() => {
                const amounts = grant.access
                  .map(
                    (accessItem) =>
                      accessItem.limits?.debitAmount?.formattedAmount
                  )
                  .filter((amount): amount is string => !!amount)
                return (
                  amounts.length > 0 && (
                    <div>
                      {amounts.length === 1
                        ? `${client} is requesting access to ${amounts[0]}.`
                        : `${client} is requesting access to the following amounts: ${amounts.join(', ')}.`}
                    </div>
                  )
                )
              })()}
            </div>
            <div className="mx-auto mt-10 flex w-full max-w-xl justify-evenly">
              <Button
                aria-label="accept"
                onClick={() => {
                  finalizeGrantRequest('accept')
                }}
              >
                Accept
              </Button>
              <Button
                intent="outline"
                aria-label="decline"
                onClick={() => {
                  finalizeGrantRequest('reject')
                }}
              >
                Decline
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  ) : (
    <div className="col-span-full m-auto my-28 px-5 text-center md:px-0">
      <div className="max-w-xl rounded-xl border-2 border-pink-dark dark:border-teal-neon px-5 py-10 shadow-lg">
        <Image
          className="mx-auto object-cover"
          src={imageName}
          alt="Grants"
          quality={100}
          width={500}
          height={150}
        />
        <div className="mt-20 text-xl">
          {(() => {
            const amounts = grant.access
              .map(
                (accessItem) => accessItem.limits?.debitAmount?.formattedAmount
              )
              .filter((amount): amount is string => !!amount)
            return (
              amounts.length > 0 && (
                <div>
                  {amounts.length === 1
                    ? `${client} was previously granted access to ${amounts[0]}.`
                    : `${client} was previously granted access to the following amounts: ${amounts.join(', ')}.`}
                </div>
              )
            )
          })()}
        </div>
        <div className="mx-auto mt-10 flex w-full max-w-xl justify-evenly">
          <Button
            aria-label="ok"
            onClick={() => {
              router.push('grants')
            }}
          >
            OK
          </Button>
        </div>
      </div>
    </div>
  )
}

const querySchema = z.object({
  interactId: z.string(),
  nonce: z.string().optional().default(''),
  clientUri: z.string(),
  clientName: z.string()
})

export const getServerSideProps: GetServerSideProps<{
  grant: GrantResponse
  grantId: string
  nonce: string
  clientName: string
  grantWalletAddress: string[]
}> = async (ctx) => {
  const result = querySchema.safeParse(ctx.query)
  if (!result.success) {
    return {
      notFound: true
    }
  }

  const grantInteractionResponse = await grantsService.getInteraction(
    result.data.interactId,
    ctx.req.headers.cookie
  )

  if (!grantInteractionResponse.success || !grantInteractionResponse.result) {
    if (grantInteractionResponse.message === 'NO_ACCESS') {
      return {
        redirect: {
          permanent: false,
          destination: `/no-access?grantId=${result.data.interactId}&nonce=${result.data.nonce}`
        }
      }
    }

    return {
      notFound: true
    }
  }

  grantInteractionResponse.result.access.map((access) => {
    access.identifier = access.identifier
      ? replaceWalletAddressProtocol(access.identifier)
      : null
    if (access.limits) {
      access.limits.receiver = access.limits.receiver
        ? replaceWalletAddressProtocol(access.limits.receiver)
        : (access.limits.receiver ?? null)

      if (access.limits.debitAmount) {
        access.limits.debitAmount.formattedAmount = formatAmount({
          value: access.limits.debitAmount.value ?? 0,
          assetCode: access.limits.debitAmount.assetCode,
          assetScale: access.limits.debitAmount.assetScale
        }).amount
      }
    }
  })
  grantInteractionResponse.result.client = result.data.clientUri

  const walletAddressList: string[] = []
  grantInteractionResponse.result.subject?.sub_ids.map((subID) =>
    walletAddressList.push(subID.id)
  )

  return {
    props: {
      grant: grantInteractionResponse.result,
      grantId: result.data.interactId,
      nonce: result.data.nonce,
      clientName: result.data.clientName,
      grantWalletAddress: walletAddressList
    }
  }
}

export default GrantInteractionPage
