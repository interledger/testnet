import { AppLayout } from '@/components/layouts/AppLayout'
import { PageHeader } from '@/components/PageHeader'
import { Passkeys } from '@/components/settings/Passkeys'
import { SettingsTabs } from '@/components/SettingsTabs'
import { passkeyService } from '@/lib/api/passkey'
import { userService } from '@/lib/api/user'
import { NextPageWithLayout } from '@/lib/types/app'
import type { PasskeyResponse } from '@wallet/shared'
import { GetServerSideProps, InferGetServerSidePropsType } from 'next/types'

type PasskeysPageProps = InferGetServerSidePropsType<typeof getServerSideProps>

const PasskeysPage: NextPageWithLayout<PasskeysPageProps> = ({ passkeys }) => {
  return (
    <>
      <PageHeader title="Passkeys" />
      <SettingsTabs />

      <div className="flex w-full flex-col md:max-w-lg">
        <Passkeys passkeys={passkeys} />
      </div>
    </>
  )
}

export const getServerSideProps: GetServerSideProps<{
  passkeys: PasskeyResponse[]
  user: { isCardsVisible: boolean }
}> = async (ctx) => {
  const [passkeys, user] = await Promise.all([
    passkeyService.list(ctx.req.headers.cookie),
    userService.me(ctx.req.headers.cookie)
  ])

  if (!passkeys.success || !user.success) {
    return { notFound: true }
  }

  return {
    props: {
      passkeys: JSON.parse(JSON.stringify(passkeys.result ?? [])),
      user: { isCardsVisible: user.result?.isCardsVisible ?? false }
    }
  }
}

PasskeysPage.getLayout = function (page) {
  return (
    <AppLayout isCardsVisible={page.props.user.isCardsVisible}>
      {page}
    </AppLayout>
  )
}

export default PasskeysPage
