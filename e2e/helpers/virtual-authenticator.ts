import type { CDPSession, Page } from '@playwright/test'

export type VirtualAuthenticator = {
  cdp: CDPSession
  authenticatorId: string
}

/**
 * Gives the page a platform authenticator (like Touch ID) that approves every
 * request, and makes the browser accept Secure Payment Confirmation dialogs.
 * Those are browser UI, so Playwright cannot click them.
 *
 * The authenticator belongs to the page and survives navigations, also to other
 * origins. Chromium only, and not in its headless shell: see `channel` in
 * `playwright.config.ts`.
 */
export async function addVirtualAuthenticator(
  page: Page
): Promise<VirtualAuthenticator> {
  const cdp = await page.context().newCDPSession(page)

  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send(
    'WebAuthn.addVirtualAuthenticator',
    {
      options: {
        protocol: 'ctap2',
        ctap2Version: 'ctap2_1',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true
      }
    }
  )
  await cdp.send('Page.setSPCTransactionMode', { mode: 'autoAccept' })

  return { cdp, authenticatorId }
}

export async function getCredentials({
  cdp,
  authenticatorId
}: VirtualAuthenticator) {
  const { credentials } = await cdp.send('WebAuthn.getCredentials', {
    authenticatorId
  })
  return credentials
}
