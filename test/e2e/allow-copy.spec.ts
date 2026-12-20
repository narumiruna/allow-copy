import type { Page } from '@playwright/test'
import {
  getActiveTabId,
  openPopup,
  openSiteAccess,
  probeInteractionRestrictions,
} from './browser-helpers'
import { expect, test } from './fixtures'
import { TEST_ORIGIN } from './test-site'

async function selectRestrictedParagraph(page: Page): Promise<string> {
  const paragraph = page.locator('p').last()
  const box = await paragraph.boundingBox()
  if (!box) throw new Error('Could not locate selectable paragraph')

  await page.mouse.move(box.x + 10, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 10, box.y + box.height / 2, { steps: 20 })
  await page.mouse.up()
  return page.evaluate(() => window.getSelection()?.toString() ?? '')
}

async function ensureAdvancedOptionsOpen(popup: Page): Promise<void> {
  const advanced = popup.getByRole('button', { name: 'Advanced Options' })
  if ((await advanced.getAttribute('aria-expanded')) !== 'true') await advanced.click()
}

for (const { fixture, handlerReady, paragraphUserSelect } of [
  { fixture: 'test-restriction.html', handlerReady: false, paragraphUserSelect: 'auto' },
  {
    fixture: 'test/fixtures/blocked-interactions.html',
    handlerReady: true,
    paragraphUserSelect: 'none',
  },
]) {
  test(`preserves distinct timing and CSS coverage in ${fixture}`, async ({ page }) => {
    await page.addInitScript(() => {
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          Reflect.set(window, '__copyHandlerAtDomReady', typeof document.oncopy === 'function')
        },
        { once: true },
      )
    })
    await page.goto(`${TEST_ORIGIN}/${fixture}`)
    expect(await page.evaluate(() => Reflect.get(window, '__copyHandlerAtDomReady'))).toBe(
      handlerReady,
    )
    expect(
      await page.evaluate(() => {
        document.body.style.userSelect = 'auto'
        const paragraph = document.querySelector('p')
        return paragraph ? getComputedStyle(paragraph).userSelect : null
      }),
    ).toBe(paragraphUserSelect)
    expect((await probeInteractionRestrictions(page))?.copyAllowed).toBe(false)
  })
}

test('enables the active site and keeps the compiled content function active after reload', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto(`${TEST_ORIGIN}/test-restriction.html`)
  const tabId = await getActiveTabId(page, serviceWorker)
  const popup = await openPopup(context, extensionId, popupPath, tabId, page.url())

  await expect(popup.locator('#siteName')).toHaveText('127.0.0.1')
  const toggle = popup.getByRole('switch', { name: 'Enable for this site' })
  await expect(toggle).not.toBeChecked()
  await expect(popup.locator('#detectedRestrictions')).toContainText(
    'Text selection disabled (CSS)',
  )

  const detectionBefore = await serviceWorker.evaluate(
    (id) => chrome.tabs.sendMessage(id, { action: 'getDetectionInfo' }),
    tabId,
  )
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(popup.locator('#status')).toContainText('Enabled for this site')
  expect(
    await serviceWorker.evaluate(
      (id) => chrome.tabs.sendMessage(id, { action: 'getDetectionInfo' }),
      tabId,
    ),
  ).toEqual(detectionBefore)

  await page.bringToFront()
  expect((await selectRestrictedParagraph(page)).length).toBeGreaterThan(0)

  await expect
    .poll(() => serviceWorker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId))
    .toBe('✓')

  await page.reload()
  await page.bringToFront()
  expect((await selectRestrictedParagraph(page)).length).toBeGreaterThan(0)

  const reopenedPopup = await openPopup(context, extensionId, popupPath, tabId, page.url())
  await expect(reopenedPopup.getByRole('switch', { name: 'Enable for this site' })).toBeChecked()
})

test('reopening the popup installs handlers in dynamically added frames', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto(`${TEST_ORIGIN}/test-restriction.html`)
  const tabId = await getActiveTabId(page, serviceWorker)
  const popup = await openPopup(context, extensionId, popupPath, tabId, page.url())
  const toggle = popup.getByRole('switch', { name: 'Enable for this site' })
  await toggle.click()
  await expect(toggle).toBeChecked()

  const frameNavigation = page.waitForEvent(
    'framenavigated',
    (frame) =>
      frame.parentFrame() === page.mainFrame() &&
      frame.url().includes('/test/fixtures/blocked-interactions.html?dynamic=1'),
  )
  await page.evaluate(() => {
    const iframe = document.createElement('iframe')
    iframe.src = '/test/fixtures/blocked-interactions.html?dynamic=1'
    document.body.appendChild(iframe)
  })
  const dynamicFrame = await frameNavigation

  expect(await probeInteractionRestrictions(dynamicFrame)).toMatchObject({
    selectAllowed: false,
    contextAllowed: false,
    copyAllowed: false,
    bodyUserSelect: 'none',
    paragraphUserSelect: 'none',
  })

  const reopenedPopup = await openPopup(context, extensionId, popupPath, tabId, page.url())
  await expect(reopenedPopup.getByRole('switch', { name: 'Enable for this site' })).toBeChecked()
  await expect
    .poll(async () => (await probeInteractionRestrictions(dynamicFrame))?.selectAllowed)
    .toBe(true)
  expect(await probeInteractionRestrictions(dynamicFrame)).toMatchObject({
    selectAllowed: true,
    contextAllowed: true,
    copyAllowed: true,
    bodyUserSelect: 'text',
    paragraphUserSelect: 'text',
  })
})

test('background reinjection reaches dynamically added frames', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto(`${TEST_ORIGIN}/test-restriction.html`)
  const tabId = await getActiveTabId(page, serviceWorker)
  const popup = await openPopup(context, extensionId, popupPath, tabId, page.url())
  const toggle = popup.getByRole('switch', { name: 'Enable for this site' })
  await toggle.click()
  await expect(toggle).toBeChecked()

  const frameNavigation = page.waitForEvent(
    'framenavigated',
    (frame) =>
      frame.parentFrame() === page.mainFrame() &&
      frame.url().includes('/test/fixtures/blocked-interactions.html?dynamic=background'),
  )
  await page.evaluate(() => {
    const iframe = document.createElement('iframe')
    iframe.src = '/test/fixtures/blocked-interactions.html?dynamic=background'
    document.body.appendChild(iframe)
  })
  const dynamicFrame = await frameNavigation
  expect((await probeInteractionRestrictions(dynamicFrame))?.selectAllowed).toBe(false)

  await page.bringToFront()
  await serviceWorker.evaluate(async () => {
    const result = await chrome.storage.sync.get(['sites'])
    const sites = result.sites as Record<string, unknown>
    const currentConfig = sites['127.0.0.1'] as Record<string, unknown>
    await chrome.storage.sync.set({
      sites: {
        ...sites,
        '127.0.0.1': { ...currentConfig, reinjectionRequested: true },
      },
    })
  })

  await expect
    .poll(async () => (await probeInteractionRestrictions(dynamicFrame))?.selectAllowed)
    .toBe(true)
})

test('exposes keyboard-operable labeled Radix controls', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto(`${TEST_ORIGIN}/test-restriction.html`)
  const popup = await openPopup(
    context,
    extensionId,
    popupPath,
    await getActiveTabId(page, serviceWorker),
    page.url(),
  )

  await expect(popup.getByRole('switch', { name: 'Enable for this site' })).toBeVisible()
  const advanced = popup.getByRole('button', { name: 'Advanced Options' })
  await advanced.focus()
  await popup.keyboard.press('Enter')
  await expect(advanced).toHaveAttribute('aria-expanded', 'true')
  await expect(popup.getByRole('checkbox', { name: 'Enable text selection' })).toBeVisible()
  if (process.env.CAPTURE_POPUP_SCREENSHOT === '1') {
    await popup.waitForTimeout(200)
    await popup.setViewportSize({ width: 340, height: 720 })
    await popup.screenshot({ path: 'docs/images/popup-radix.png', fullPage: true })
  }
})

test('applies and persists individual feature changes', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto(`${TEST_ORIGIN}/test-restriction.html`)
  const tabId = await getActiveTabId(page, serviceWorker)
  const popup = await openPopup(context, extensionId, popupPath, tabId, page.url())

  await popup.getByRole('switch', { name: 'Enable for this site' }).click()
  await ensureAdvancedOptionsOpen(popup)
  const textSelection = popup.getByRole('checkbox', { name: 'Enable text selection' })
  await textSelection.click()
  await expect(textSelection).not.toBeChecked()

  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).userSelect))
    .toBe('none')

  const reopenedPopup = await openPopup(context, extensionId, popupPath, tabId, page.url())
  await ensureAdvancedOptionsOpen(reopenedPopup)
  await expect(
    reopenedPopup.getByRole('checkbox', { name: 'Enable text selection' }),
  ).not.toBeChecked()
})

test('a delayed style retry cannot overwrite a newer update', async ({
  page,
  context,
  extensionId,
  popupPath,
  serviceWorker,
}) => {
  await page.goto(`${TEST_ORIGIN}/test/fixtures/blocked-interactions.html`)
  const tabId = await getActiveTabId(page, serviceWorker)
  const popup = await openPopup(context, extensionId, popupPath, tabId, page.url())
  await expect(popup.locator('#siteName')).toHaveText('127.0.0.1')
  // Hold the installer's frame callbacks in its isolated world, not the page world.
  await serviceWorker.evaluate(async (id) => {
    await chrome.scripting.executeScript({
      target: { tabId: id },
      func: () => {
        const head = document.head
        head.remove()
        document.body.style.cursor = 'wait'
        const raf = window.requestAnimationFrame
        const frames: FrameRequestCallback[] = []
        window.requestAnimationFrame = (callback) => frames.push(callback)
        Reflect.set(window, 'restoreHead', () => document.documentElement.prepend(head))
        Reflect.set(window, 'releaseFrames', () => {
          window.requestAnimationFrame = raf
          for (const frame of frames) frame(performance.now())
          return frames.length
        })
      },
    })
  }, tabId)
  const send = async (action: string, selection: boolean) => {
    const response = await serviceWorker.evaluate(
      ({ id, message }) => chrome.tabs.sendMessage(id, message),
      {
        id: tabId,
        message: {
          action,
          hostname: '127.0.0.1',
          enabled: true,
          features: {
            textSelection: selection,
            cursor: !selection,
            copyPaste: false,
            contextMenu: false,
          },
        },
      },
    )
    expect(response).toEqual({ success: true })
  }
  const run = (name: string) =>
    serviceWorker.evaluate(
      async ({ id, name }) => {
        const [result] = await chrome.scripting.executeScript({
          target: { tabId: id },
          func: (key: string) => Reflect.get(window, key)(),
          args: [name],
        })
        return result.result
      },
      { id: tabId, name },
    )
  const sample = () =>
    page
      .locator('p')
      .first()
      .evaluate((p) => {
        const style = getComputedStyle(p)
        return [
          style.userSelect,
          style.cursor,
          document.querySelectorAll('#allow-copy-style').length,
        ]
      })
  await send('toggleSite', true)
  await run('restoreHead')
  await send('updateFeatures', false)
  expect(await sample()).toEqual(['none', 'auto', 1])
  expect(await run('releaseFrames')).toBeGreaterThan(0)
  await send('toggleSite', false)
  expect(await sample()).toEqual(['none', 'auto', 1])
  await page.locator('#allow-copy-style').evaluate((node) => node.remove())
  await expect.poll(sample).toEqual(['none', 'auto', 1])
})

test('restores blocked selection and context menu on the local regression fixture', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto(`${TEST_ORIGIN}/test/fixtures/blocked-interactions.html`)
  const before = await probeInteractionRestrictions(page)
  expect(before).toMatchObject({
    selectAllowed: false,
    contextAllowed: false,
    copyAllowed: false,
    bodyUserSelect: 'none',
    paragraphUserSelect: 'none',
  })

  const popup = await openPopup(
    context,
    extensionId,
    popupPath,
    await getActiveTabId(page, serviceWorker),
    page.url(),
  )
  await popup.getByRole('switch', { name: 'Enable for this site' }).click()

  await page.bringToFront()
  await expect
    .poll(async () => (await probeInteractionRestrictions(page))?.selectAllowed)
    .toBe(true)
  expect(await probeInteractionRestrictions(page)).toMatchObject({
    selectAllowed: true,
    contextAllowed: true,
    copyAllowed: true,
    bodyUserSelect: 'text',
    paragraphUserSelect: 'text',
  })
})

test('rejects a supported URL hint that does not match the target tab', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto(`${TEST_ORIGIN}/test-restriction.html`)
  const popup = await openPopup(
    context,
    extensionId,
    popupPath,
    await getActiveTabId(page, serviceWorker),
    'https://attacker.example/',
  )

  await expect(popup.locator('#siteName')).not.toHaveText('attacker.example')
  await expect(popup.getByRole('switch', { name: 'Enable for this site' })).toBeDisabled()
})

test('disables controls but opens Site access from an unsupported page', async ({
  page,
  context,
  serviceWorker,
  extensionId,
  popupPath,
}) => {
  await page.goto('chrome://extensions/')
  const popup = await openPopup(
    context,
    extensionId,
    popupPath,
    await getActiveTabId(page, serviceWorker),
    page.url(),
  )

  await expect(popup.locator('#siteName')).toHaveText('Unsupported page')
  await expect(popup.getByRole('switch', { name: 'Enable for this site' })).toBeDisabled()
  await expect(popup.locator('#status')).toContainText('Not available on this page')
  await openSiteAccess(popup, extensionId)
})
