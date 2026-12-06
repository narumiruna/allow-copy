import { type BrowserContext, expect, type Frame, type Page, type Worker } from '@playwright/test'

export async function getActiveTabId(page: Page, serviceWorker: Worker): Promise<number> {
  await page.bringToFront()
  return serviceWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (typeof tab?.id !== 'number') throw new Error('Active tab is unavailable')
    return tab.id
  })
}

export async function openPopup(
  context: BrowserContext,
  extensionId: string,
  popupPath: string,
  tabId: number,
  url: string,
): Promise<Page> {
  const popup = await context.newPage()
  await popup.goto(
    `chrome-extension://${extensionId}/${popupPath}?tabId=${tabId}&url=${encodeURIComponent(url)}`,
  )
  return popup
}

export async function openSiteAccess(popup: Page, extensionId: string): Promise<Page> {
  const [options] = await Promise.all([
    popup.context().waitForEvent('page'),
    popup.getByText('Manage site access', { exact: true }).press('Enter'),
  ])
  await expect(options.getByRole('heading', { name: 'Site access', exact: true })).toBeVisible()
  expect(options.url()).toMatch(new RegExp(`^chrome-extension://${extensionId}/`))
  return options
}

export async function probeInteractionRestrictions(page: Frame | Page) {
  return page.evaluate(() => {
    const paragraph = document.querySelector('p')
    if (!paragraph) return null

    const selectEvent = new Event('selectstart', { bubbles: true, cancelable: true })
    const contextEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
    })
    const copyEvent = new Event('copy', { bubbles: true, cancelable: true })

    return {
      selectAllowed: paragraph.dispatchEvent(selectEvent),
      contextAllowed: paragraph.dispatchEvent(contextEvent),
      copyAllowed: paragraph.dispatchEvent(copyEvent),
      bodyUserSelect: getComputedStyle(document.body).userSelect,
      paragraphUserSelect: getComputedStyle(paragraph).userSelect,
    }
  })
}

export const BLOCKED_INTERACTIONS = {
  selectAllowed: false,
  contextAllowed: false,
  copyAllowed: false,
  bodyUserSelect: 'none',
  paragraphUserSelect: 'none',
}

export const RESTORED_INTERACTIONS = {
  selectAllowed: true,
  contextAllowed: true,
  copyAllowed: true,
  bodyUserSelect: 'text',
  paragraphUserSelect: 'text',
}
