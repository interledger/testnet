import { expect } from '@playwright/test'
import { findTransaction } from '../../helpers/transactions'
import {
  addVirtualAuthenticator,
  getCredentials
} from '../../helpers/virtual-authenticator'
import { Given, Then, When } from './fixtures'

const boutiqueUrl = process.env.TEST_BOUTIQUE_URL || 'https://boutique.test'

Given('my device has a platform authenticator', async ({ page, flow }) => {
  flow.authenticator = await addVirtualAuthenticator(page)
})

When(
  'I register a passkey named {string} in the wallet',
  async ({ page, flow }, name: string) => {
    await page.goto('/settings/passkeys')
    await expect(page.getByText('You have no passkeys yet.')).toBeVisible()

    await page.getByLabel('Passkey name').fill(name)
    await page.getByRole('button', { name: 'add passkey' }).click()

    await expect(page.getByText('Your passkey was registered.')).toBeVisible()
    await flow.takeScreenshot('passkey-registered')
    await page.locator('#closeButtonSuccess').click()
  }
)

Then(
  'I should see {string} in my list of passkeys',
  async ({ page, flow }, name: string) => {
    await expect(page.getByRole('button', { name })).toBeVisible()
    await flow.takeScreenshot('passkey-listed')
  }
)

Then(
  'my device should hold a passkey for the wallet',
  async ({ page, flow }) => {
    if (!flow.authenticator) throw new Error('Missing virtual authenticator')

    const credentials = await getCredentials(flow.authenticator)
    expect(credentials).toHaveLength(1)
    expect(credentials[0].rpId).toBe(new URL(page.url()).hostname)
  }
)

When(
  'I check out {string} in the Boutique',
  async ({ page, flow }, productSlug: string) => {
    if (!flow.eurAccountPath) throw new Error('Missing EUR account path')

    await page.goto(flow.eurAccountPath)
    const walletAddress = (
      await page.locator('p.decoration-dashed').first().innerText()
    ).trim()

    await page.goto(`${boutiqueUrl}/products/${productSlug}`)
    await page.getByRole('button', { name: 'add to cart' }).click()
    await page.getByRole('button', { name: 'Open shopping cart' }).click()
    await page.getByRole('button', { name: 'go to shopping cart' }).click()
    await page.getByRole('link', { name: 'go to checkout' }).click()

    // The payment method tabs are unnamed logos; only Open Payments is enabled.
    await page.getByRole('tab', { disabled: false }).click()
    await page.getByLabel('Wallet Address').fill(walletAddress)
    await flow.takeScreenshot('boutique-checkout')
  }
)

When('I pay using my passkey', async ({ page, flow }) => {
  // From here on, the browser must stay in the shop.
  flow.visitedOrigins = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      flow.visitedOrigins?.push(new URL(frame.url()).origin)
    }
  })

  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname.endsWith('/orders') &&
        r.request().method() === 'POST'
    ),
    page.getByRole('button', { name: 'pay using a passkey' }).click()
  ])
  expect(response.ok(), `POST /orders returned ${response.status()}`).toBe(true)

  const { result } = await response.json()
  expect(
    result.spc,
    'The auth server did not offer Secure Payment Confirmation'
  ).toBeDefined()
  expect(result.spc.total.currency).toBe('EUR')
  flow.expectedDebitAmount = Number(result.spc.total.value)
  flow.orderUrl = `${response.url()}/${result.orderId}`
})

Then(
  'I should see the Boutique order confirmation without visiting my wallet',
  async ({ page, flow }) => {
    await expect(page).toHaveURL(
      /\/checkout\/confirmation\?orderId=.+&interaction=spc$/
    )
    // The text is animated word by word, so it has no spaces in the DOM.
    await expect(page.getByRole('main')).toContainText(
      /Thank\s*you\s*for\s*your\s*order!/,
      { timeout: 60_000 }
    )
    await flow.takeScreenshot('boutique-order-confirmed')

    const origins = new Set(flow.visitedOrigins)
    expect([...origins]).toEqual([new URL(boutiqueUrl).origin])
  }
)

Then('the Boutique order should be completed', async ({ page, flow }) => {
  if (!flow.orderUrl) throw new Error('Missing Boutique order')

  const status = await page.evaluate(async (url) => {
    const response = await fetch(url)
    return (await response.json()).result.status
  }, flow.orderUrl)
  expect(status).toBe('COMPLETED')
})

Then(
  'I should see the Boutique payment debited from my EUR account',
  async ({ page, flow }) => {
    const expected = flow.expectedDebitAmount
    if (expected === undefined) throw new Error('Missing expected amount')

    await page.goto(`/transactions?accountId=${flow.eurAccountId}`)
    const match = await findTransaction(
      page,
      (m) => m.direction === 'debit' && Math.abs(m.amount - expected) < 0.01
    )
    await flow.takeScreenshot('boutique-payment-debited')

    expect(
      match,
      `Expected an outgoing transaction of ${expected} EUR`
    ).not.toBeNull()
  }
)
