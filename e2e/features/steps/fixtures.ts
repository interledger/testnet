import { createBdd, test as base } from 'playwright-bdd'
import {
  type Credentials,
  createUniqueCredentials
} from '../../helpers/local-wallet'
import type { VirtualAuthenticator } from '../../helpers/virtual-authenticator'
import { mkdir } from 'node:fs/promises'

type FlowState = {
  credentials: Credentials
  screenshotCounter: number
  accountPath?: string
  initialBalance?: number
  postDepositBalance?: number
  depositAmount?: number
  initialTransactionRows?: number
  postDepositTransactionRows?: number
  delayedRefreshTransactionRows?: number
  latestTransactionAmount?: number
  // Cross-currency transfer state
  eurAccountId?: string
  eurAccountPath?: string
  usdAccountId?: string
  usdAccountPath?: string
  usdWalletAddressUrl?: string
  expectedDebitAmount?: number
  expectedReceiveAmount?: number
  // Passkey payment state
  authenticator?: VirtualAuthenticator
  visitedOrigins?: string[]
  orderUrl?: string
  featureName: string
  takeScreenshot: (name: string) => Promise<void>
}

export const test = base.extend<{ flow: FlowState }>({
  flow: async ({ page }, use, testInfo) => {
    // Extract feature name from the generated test file path
    // e.g., ".features-gen/auth-signup-dashboard.feature.spec.js" → "auth-signup-dashboard"
    const testFile = testInfo.file
    const fileName = testFile.split('/').pop() || 'unknown'
    const featureName = fileName
      .replace('.feature.spec.js', '')
      .replace('.feature.spec.ts', '')
      .replace('.spec.js', '')
      .replace('.spec.ts', '')

    const state: FlowState = {
      credentials: createUniqueCredentials(),
      screenshotCounter: 0,
      featureName,
      takeScreenshot: async (name: string) => {
        state.screenshotCounter += 1
        const screenshotDir = `test-results/${featureName}`
        await mkdir(screenshotDir, { recursive: true })
        await page.screenshot({
          path: `${screenshotDir}/${String(state.screenshotCounter).padStart(3, '0')}-${name}.png`,
          fullPage: true
        })
      }
    }

    // eslint-disable-next-line react-hooks/rules-of-hooks
    await use(state)
  }
})

export const { Given, When, Then } = createBdd(test)
