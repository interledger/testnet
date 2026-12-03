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
import { FEATURES_ENABLED, THEME } from '@/utils/constants'
import { Logo, LogoWallet } from '@/ui/Logo'
import { useEffect } from 'react'

type GrantInteractionPageProps = InferGetServerSidePropsType<
  typeof getServerSideProps
>

type GrantAccess = GrantResponse['access'][number]

const formatList = (items: string[]) =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

const describeAccess = ({ type, actions, identifier }: GrantAccess) => {
  const verbs: Record<string, string> = {
    create: 'make',
    read: 'view',
    list: 'list'
  }
  const permission =
    type === 'outgoing-payment'
      ? `${formatList(actions.map((action) => verbs[action] ?? action))} outgoing payments`
      : `perform ${actions.join(', ')} actions on ${type}`
  return `${permission}${identifier ? ` ${type === 'outgoing-payment' ? 'from' : 'for'} ${identifier}` : ''}`
}

const formatDuration = (duration: string) => {
  const units: Record<string, string>[] = [
    { Y: 'year', M: 'month', W: 'week', D: 'day' },
    { H: 'hour', M: 'minute', S: 'second' }
  ]
  const parts = duration
    .slice(1)
    .split('T')
    .flatMap((part, index) =>
      [...part.matchAll(/(\d+(?:[.,]\d+)?)([A-Z])/g)].map(
        ([, amount, unit]) => {
          const label = units[index]?.[unit] ?? unit
          const value = amount.replace(',', '.')
          return `${value} ${label}${Number(value) === 1 ? '' : 's'}`
        }
      )
    )
  return parts.length ? formatList(parts) : null
}

const formatInterval = (interval: string) => {
  const [repeat, first, second] = interval.split('/')
  const dateIsEnd = first?.startsWith('P') ?? false
  const cadence = formatDuration(dateIsEnd ? (first ?? '') : (second ?? ''))
  if (!repeat?.startsWith('R') || !cadence) return 'repeats on a schedule'
  const date = dateIsEnd ? second : first
  const dateText = date
    ? `, ${dateIsEnd ? 'ending' : 'starting'} ${new Date(date).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC`
    : ''
  if (repeat === 'R0') return `valid for ${cadence}${dateText}, with no renewal`
  return `repeats every ${cadence}${repeat.length > 1 ? `, ${repeat.slice(1)} times` : ''}${dateText}`
}

const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1)

const describeGrantAccess = (access: GrantAccess) => {
  const limits = access.limits
  return [
    `${capitalize(describeAccess(access))}.`,
    ...(limits?.debitAmount?.formattedAmount
      ? [
          `Up to ${limits.debitAmount.formattedAmount} may be debited from your wallet.`
        ]
      : []),
    ...(limits?.receiveAmount?.formattedAmount
      ? [
          `Recipients may receive up to ${limits.receiveAmount.formattedAmount} (your wallet may be debited a different amount).`
        ]
      : []),
    ...(limits?.interval
      ? [`${capitalize(formatInterval(limits.interval))}.`]
      : [])
  ]
}

const GrantInteractionPage = ({
  grant,
  interactionId,
  nonce,
  clientName,
  grantWalletAddress
}: GrantInteractionPageProps) => {
  const [openDialog, closeDialog] = useDialog()
  const router = useRouter()
  const isPendingGrant = grant.state === 'PENDING'
  const client = clientName ? clientName : grant.client
  const imageName =
    THEME === 'dark' ? '/grants-dark.webp' : '/grants-light.webp'

  async function finalizeGrantRequest(action: string) {
    const response = await grantsService.finalizeInteraction({
      interactionId: interactionId,
      nonce: nonce,
      action: action
    })

    if (!response.success) {
      openDialog(
        <ErrorDialog onClose={() => closeDialog()} content={response.message} />
      )
      return
    }

    router.push(
      `${process.env.NEXT_PUBLIC_AUTH_HOST}/interact/${interactionId}/${nonce}/finish`
    )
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
            <div className="mt-20 space-y-3 text-left text-base">
              <p className="font-semibold">
                {client} is requesting the following access:
              </p>
              {grant.access.map((accessItem, index) => (
                <div key={index} className="space-y-1">
                  {describeGrantAccess(accessItem).map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </div>
              ))}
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
        <div className="mt-20 space-y-3 text-left text-xl">
          <p className="font-semibold">
            {client} was previously granted the following access:
          </p>
          {grant.access.map((accessItem, index) => (
            <div key={index} className="space-y-1">
              {describeGrantAccess(accessItem).map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          ))}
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
  nonce: z.string(),
  clientUri: z.string(),
  clientName: z.string()
})

export const getServerSideProps: GetServerSideProps<{
  grant: GrantResponse
  interactionId: string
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
    result.data.nonce,
    ctx.req.headers.cookie
  )

  if (!grantInteractionResponse.success || !grantInteractionResponse.result) {
    if (grantInteractionResponse.message === 'NO_ACCESS') {
      return {
        redirect: {
          permanent: false,
          destination: `/no-access?interactionId=${result.data.interactId}&nonce=${result.data.nonce}`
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
      if (access.limits.receiveAmount) {
        access.limits.receiveAmount.formattedAmount = formatAmount({
          value: access.limits.receiveAmount.value,
          assetCode: access.limits.receiveAmount.assetCode,
          assetScale: access.limits.receiveAmount.assetScale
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
      interactionId: result.data.interactId,
      nonce: result.data.nonce,
      clientName: result.data.clientName,
      grantWalletAddress: walletAddressList
    }
  }
}

export default GrantInteractionPage
