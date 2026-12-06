import {
  BLOCKED_INTERACTIONS,
  getActiveTabId,
  openPopup,
  openSiteAccess,
  probeInteractionRestrictions,
  RESTORED_INTERACTIONS,
} from './browser-helpers'
import { expect, test } from './fixtures'
import { BLOCKED_INTERACTIONS_URL } from './test-site'

const HOSTNAME = new URL(BLOCKED_INTERACTIONS_URL).hostname

test('pauses open persistent pages and leaves the saved fixes and browser access available', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  const readSites = () =>
    serviceWorker.evaluate(async () => {
      const { sites } = await chrome.storage.sync.get('sites')
      return sites as Record<string, Record<string, unknown>>
    })
  const readOrigins = () =>
    serviceWorker.evaluate(async () => (await chrome.permissions.getAll()).origins?.sort())
  const badgeText = (tabId: number) =>
    serviceWorker.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), tabId)

  await serviceWorker.evaluate(() =>
    chrome.storage.sync.set({ sites: { localhost: { enabled: true } } }),
  )
  await page.goto(BLOCKED_INTERACTIONS_URL)
  const tabId = await getActiveTabId(page, serviceWorker)
  const popup = await openPopup(context, extensionId, popupPath, tabId, page.url())
  const persistentSwitch = popup.getByRole('switch', { name: 'Enable for this site' })
  await expect(persistentSwitch).not.toBeChecked()

  const options = await openSiteAccess(popup, extensionId)
  const row = options
    .getByRole('row')
    .filter({ has: options.getByRole('rowheader', { name: HOSTNAME }) })
  const pause = row.getByRole('button', { name: `Pause ${HOSTNAME}` })
  await expect(row.getByRole('cell', { name: 'Off', exact: true })).toBeVisible()
  await expect(row.getByText('HTTP', { exact: true })).toBeVisible()
  await expect(row.getByText('HTTPS', { exact: true })).toBeVisible()
  const noAccessRow = options
    .getByRole('row')
    .filter({ has: options.getByRole('rowheader', { name: 'localhost' }) })
  await expect(noAccessRow.getByRole('cell', { name: 'On', exact: true })).toBeVisible()
  await expect(noAccessRow.getByRole('cell', { name: 'None', exact: true })).toBeVisible()

  await popup.bringToFront()
  await persistentSwitch.click()
  await expect(persistentSwitch).toBeChecked()
  await popup.getByRole('button', { name: 'Advanced Options' }).click()
  const cursorFix = popup.getByRole('checkbox', { name: 'Restore cursor styles' })
  await cursorFix.click()
  await expect(cursorFix).not.toBeChecked()

  const other = await context.newPage()
  await other.goto(`${BLOCKED_INTERACTIONS_URL}?other-tab`)
  const otherTabId = await getActiveTabId(other, serviceWorker)
  for (const [tab, id] of [
    [page, tabId],
    [other, otherTabId],
  ] as const) {
    await expect.poll(() => probeInteractionRestrictions(tab)).toEqual(RESTORED_INTERACTIONS)
    await expect.poll(() => badgeText(id)).toBe('✓')
    await tab.evaluate(() => {
      document.documentElement.dataset.beforePause = 'true'
    })
  }
  const savedSites = await readSites()
  expect(savedSites[HOSTNAME]).toMatchObject({ enabled: true, features: { cursor: false } })
  const savedOrigins = await readOrigins()
  expect(savedOrigins).toEqual([`http://${HOSTNAME}/*`, `https://${HOSTNAME}/*`])

  await expect(row.getByRole('cell', { name: 'On', exact: true })).toBeVisible()
  await expect(pause).toBeEnabled()
  await options.bringToFront()
  await pause.press('Enter')
  await expect(options.getByRole('status')).toContainText(`Paused fixes for ${HOSTNAME}`)
  await expect(row.getByRole('cell', { name: 'Off', exact: true })).toBeVisible()
  await expect(pause).toBeDisabled()
  await expect(row.getByText('HTTP', { exact: true })).toBeVisible()
  await expect(row.getByText('HTTPS', { exact: true })).toBeVisible()
  expect(await readOrigins()).toEqual(savedOrigins)
  expect(await readSites()).toEqual({
    ...savedSites,
    [HOSTNAME]: { ...savedSites[HOSTNAME], enabled: false },
  })

  for (const [tab, id] of [
    [page, tabId],
    [other, otherTabId],
  ] as const) {
    await expect.poll(() => probeInteractionRestrictions(tab)).toEqual(BLOCKED_INTERACTIONS)
    await expect.poll(() => badgeText(id)).toBe('')
    await expect(tab.locator('html')).toHaveAttribute('data-before-pause', 'true')
  }

  const reopened = await openPopup(context, extensionId, popupPath, tabId, page.url())
  const resume = reopened.getByRole('switch', { name: 'Enable for this site' })
  await expect(resume).not.toBeChecked()
  await resume.click()
  await expect(resume).toBeChecked()
  await expect(reopened.getByRole('checkbox', { name: 'Restore cursor styles' })).not.toBeChecked()
  await expect.poll(() => probeInteractionRestrictions(page)).toEqual(RESTORED_INTERACTIONS)
  await expect(row.getByRole('cell', { name: 'On', exact: true })).toBeVisible()

  await page.evaluate(() => {
    window.addEventListener('pageshow', ({ persisted }) => {
      document.documentElement.dataset.cached = String(persisted)
    })
  })
  await page.goto(`${BLOCKED_INTERACTIONS_URL}?navigate-away`)
  await page.goBack({ waitUntil: 'commit' })
  await expect(page.locator('html')).toHaveAttribute('data-cached', 'true')
  await expect.poll(() => probeInteractionRestrictions(page)).toEqual(RESTORED_INTERACTIONS)
})
