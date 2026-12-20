import type { Page, Worker } from '@playwright/test'
import {
  BLOCKED_INTERACTIONS,
  getActiveTabId,
  openPopup,
  probeInteractionRestrictions,
  RESTORED_INTERACTIONS,
} from './browser-helpers'
import { expect, test } from './fixtures'
import { BLOCKED_INTERACTIONS_URL } from './test-site'

const HOSTNAME = new URL(BLOCKED_INTERACTIONS_URL).hostname
const OTHER_HOST_URL = BLOCKED_INTERACTIONS_URL.replace(HOSTNAME, 'localhost')
const ENABLE = 'Enable on this page only'
const STOP = 'Stop on this page'
const ENABLED = 'Enabled on this page only'

test.use({ productionManifest: true })

async function openToolbarPopup(
  page: Page,
  serviceWorker: Worker,
  extensionId: string,
  popupPath: string,
): Promise<Page> {
  const tabId = await getActiveTabId(page, serviceWorker)
  const context = page.context()
  const browser = context.browser()
  if (!browser) throw new Error('Chromium browser is unavailable')
  const session = await browser.newBrowserCDPSession()
  try {
    // The toolbar action targets the tab, not its renderer's page target.
    const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const [target, duplicate] = targetInfos.filter(({ url }) => url === page.url())
    if (!target || duplicate) throw new Error(`Expected one browser tab with URL ${page.url()}`)
    await session.send('Extensions.triggerAction', { id: extensionId, targetId: target.targetId })
  } finally {
    await session.detach()
  }
  // Headless Chromium does not expose the native toolbar popup as a Playwright page.
  return openPopup(context, extensionId, popupPath, tabId, page.url())
}

function readExtensionState(serviceWorker: Worker, tabId: number) {
  return serviceWorker.evaluate(
    async ({ tabId, hostname }) => ({
      sync: await chrome.storage.sync.get(),
      session: await chrome.storage.session.get(),
      local: await chrome.storage.local.get(),
      origins: (await chrome.permissions.getAll()).origins ?? [],
      hasPersistentAccess: await chrome.permissions.contains({ origins: [`http://${hostname}/*`] }),
      badge: await chrome.action.getBadgeText({ tabId }),
    }),
    { tabId, hostname: HOSTNAME },
  )
}

test('round-trips a disabled cursor setting for the literal __proto__ hostname', async ({
  page,
  extensionId,
  popupPath,
  serviceWorker,
}) => {
  await page.route('http://__proto__/**', async (route) => {
    const response = await route.fetch({ url: BLOCKED_INTERACTIONS_URL })
    await route.fulfill({ response })
  })
  await page.goto('http://__proto__/')
  await serviceWorker.evaluate(() =>
    chrome.storage.sync.set({
      sites: { 'neighbor.test': false },
      uiState: { advancedExpanded: true },
    }),
  )
  const open = async () => {
    const popup = await openToolbarPopup(page, serviceWorker, extensionId, popupPath)
    await expect(popup.locator('#siteName')).toHaveText('__proto__')
    await expect(popup.getByRole('switch')).not.toBeChecked()
    return { popup, cursor: popup.getByRole('checkbox', { name: 'Restore cursor styles' }) }
  }
  const { popup, cursor } = await open()
  await expect(cursor).toBeChecked()
  await cursor.click()
  await expect(cursor).toBeEnabled()
  await popup.close()
  const stored = await serviceWorker.evaluate(async () => {
    const { sites } = (await chrome.storage.sync.get('sites')) as { sites: Record<string, unknown> }
    return {
      own: Object.hasOwn(sites, '__proto__'),
      neighbor: sites['neighbor.test'],
      ordinary: Object.getPrototypeOf(sites) === Object.prototype,
    }
  })
  expect(stored).toEqual({ own: true, neighbor: false, ordinary: true })
  await expect((await open()).cursor).not.toBeChecked()
})

test('temporarily uses saved fixes without granting site access or changing storage', async ({
  page,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await serviceWorker.evaluate(
    (hostname) =>
      chrome.storage.sync.set({
        sites: {
          [hostname]: {
            enabled: true,
            features: { textSelection: true, contextMenu: false, copyPaste: true, cursor: true },
          },
        },
        uiState: { advancedExpanded: true },
      }),
    HOSTNAME,
  )
  await page.goto(BLOCKED_INTERACTIONS_URL)
  const tabId = await getActiveTabId(page, serviceWorker)
  const before = await readExtensionState(serviceWorker, tabId)
  expect(before).toMatchObject({ origins: [], hasPersistentAccess: false, badge: '' })

  const popup = await openToolbarPopup(page, serviceWorker, extensionId, popupPath)
  const persistentSwitch = popup.getByRole('switch', { name: 'Enable for this site' })
  await expect(persistentSwitch).not.toBeChecked()
  const enable = popup.getByRole('button', { name: ENABLE })
  await expect(enable).toBeEnabled()
  expect(await probeInteractionRestrictions(page)).toEqual(BLOCKED_INTERACTIONS)
  expect(await readExtensionState(serviceWorker, tabId)).toEqual(before)

  await enable.click()
  await expect(popup.getByText(ENABLED, { exact: true })).toBeVisible()
  await expect(persistentSwitch).not.toBeChecked()
  await expect
    .poll(() => probeInteractionRestrictions(page))
    .toEqual({
      ...RESTORED_INTERACTIONS,
      contextAllowed: false,
    })
  const menuFix = popup.getByRole('checkbox', { name: 'Enable right-click menu' })
  await expect(menuFix).not.toBeChecked()
  await expect(menuFix).toBeDisabled()
  expect(await readExtensionState(serviceWorker, tabId)).toEqual(before)
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0)

  await popup.close()
  const reopened = await openToolbarPopup(page, serviceWorker, extensionId, popupPath)
  await expect(reopened.getByText(ENABLED, { exact: true })).toBeVisible()
  await reopened.getByRole('button', { name: STOP }).click()
  await expect(reopened.getByRole('button', { name: ENABLE })).toBeEnabled()
  await expect.poll(() => probeInteractionRestrictions(page)).toEqual(BLOCKED_INTERACTIONS)
  expect(await readExtensionState(serviceWorker, tabId)).toEqual(before)
})

test('temporary fixes are limited to the selected tab and its top-level document', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto(BLOCKED_INTERACTIONS_URL)
  const frameNavigation = page.waitForEvent(
    'framenavigated',
    (frame) => frame.parentFrame() === page.mainFrame() && frame.url() === OTHER_HOST_URL,
  )
  await page.evaluate((url) => {
    const iframe = document.createElement('iframe')
    iframe.src = url
    document.body.appendChild(iframe)
  }, OTHER_HOST_URL)
  const frame = await frameNavigation
  await frame.waitForLoadState()

  const popup = await openToolbarPopup(page, serviceWorker, extensionId, popupPath)
  await popup.getByRole('button', { name: ENABLE }).click()
  await expect.poll(() => probeInteractionRestrictions(page)).toEqual(RESTORED_INTERACTIONS)
  expect(await probeInteractionRestrictions(frame)).toEqual(BLOCKED_INTERACTIONS)
  await popup.close()

  for (const url of [`${BLOCKED_INTERACTIONS_URL}?other-tab`, OTHER_HOST_URL]) {
    const otherTab = await context.newPage()
    await otherTab.goto(url)
    const otherPopup = await openToolbarPopup(otherTab, serviceWorker, extensionId, popupPath)
    await expect(otherPopup.getByRole('button', { name: ENABLE })).toBeEnabled()
    expect(await probeInteractionRestrictions(otherTab)).toEqual(BLOCKED_INTERACTIONS)
    await otherPopup.close()
    await otherTab.close()
  }
  expect(await probeInteractionRestrictions(page)).toEqual(RESTORED_INTERACTIONS)
})

test('temporary fixes survive fragment changes but not reload or a Back cache restore', async ({
  page,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.addInitScript(() => {
    window.addEventListener('pageshow', (event) => {
      Reflect.set(window, '__restoredFromBackForwardCache', event.persisted)
    })
  })
  await page.goto(BLOCKED_INTERACTIONS_URL)
  const popup = await openToolbarPopup(page, serviceWorker, extensionId, popupPath)
  await popup.getByRole('button', { name: ENABLE }).click()
  await expect(popup.getByText(ENABLED, { exact: true })).toBeVisible()
  await popup.close()

  await page.evaluate(() => {
    location.hash = 'same-document'
  })
  const fragmentUrl = `${BLOCKED_INTERACTIONS_URL}#same-document`
  await expect(page).toHaveURL(fragmentUrl)
  const afterFragment = await openToolbarPopup(page, serviceWorker, extensionId, popupPath)
  await expect(afterFragment.getByRole('button', { name: STOP })).toBeEnabled()
  expect(await probeInteractionRestrictions(page)).toEqual(RESTORED_INTERACTIONS)
  await afterFragment.close()

  await page.reload()
  expect(await probeInteractionRestrictions(page)).toEqual(BLOCKED_INTERACTIONS)
  const afterReload = await openToolbarPopup(page, serviceWorker, extensionId, popupPath)
  await afterReload.getByRole('button', { name: ENABLE }).click()
  await expect(afterReload.getByText(ENABLED, { exact: true })).toBeVisible()
  await afterReload.close()

  await page.goto(`${BLOCKED_INTERACTIONS_URL}?new-document`)
  expect(await probeInteractionRestrictions(page)).toEqual(BLOCKED_INTERACTIONS)
  await page.goBack({ waitUntil: 'commit' })
  await expect(page).toHaveURL(fragmentUrl)
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, '__restoredFromBackForwardCache')))
    .toBe(true)
  expect(await probeInteractionRestrictions(page)).toEqual(BLOCKED_INTERACTIONS)
  const afterBack = await openToolbarPopup(page, serviceWorker, extensionId, popupPath)
  await expect(afterBack.getByRole('button', { name: ENABLE })).toBeEnabled()
})
