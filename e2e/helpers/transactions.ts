import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

export function parseAmountFromText(text: string): number {
  const normalized = text.replace(/,/g, '').replace(/[^0-9.]/g, '')
  const parsed = Number.parseFloat(normalized)

  if (Number.isNaN(parsed)) {
    throw new Error(`Unable to parse amount from text: "${text}"`)
  }

  return parsed
}

export type TransactionMatch = {
  direction: 'debit' | 'credit'
  amount: number
}

/**
 * Poll a per-account transactions page (reloading between attempts) until a row
 * matching the given predicate appears. Cross-currency payments settle via ILP
 * webhooks, so the transaction may not be present on first render.
 */
export async function findTransaction(
  page: Page,
  predicate: (match: TransactionMatch) => boolean
): Promise<TransactionMatch | null> {
  // Cross-currency payments can take a while to settle; poll (reloading between
  // attempts) until a matching row appears, checking after every reload.
  for (let attempt = 0; attempt < 20; attempt++) {
    if (attempt > 0) {
      await page.waitForTimeout(3000)
      await page.reload()
      await expect(page).toHaveURL(/\/transactions/)
      await expect(
        page.getByRole('heading', { name: 'Transactions' })
      ).toBeVisible()
    }

    const rows = page.locator('#transactionsList tbody tr.cursor-pointer')
    const count = await rows.count()

    for (let i = 0; i < count; i++) {
      const amountText = (
        await rows.nth(i).locator('td').nth(2).innerText()
      ).trim()
      const match: TransactionMatch = {
        direction: amountText.startsWith('-') ? 'debit' : 'credit',
        amount: parseAmountFromText(amountText)
      }
      if (predicate(match)) {
        return match
      }
    }
  }

  return null
}
