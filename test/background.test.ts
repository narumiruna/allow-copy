import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_FEATURES, getSiteConfig } from '../src/lib/storage'
import { createStorageArea } from './helpers/storage'

const hostname = 'example.com'
const url = `https://${hostname}/article`
const documentId = 'current-document'
const optionsSender = { url: 'chrome-extension://test/options/index.html' }
const features = { ...DEFAULT_FEATURES, cursor: false }

async function setup(enabled = false) {
  const sync = createStorageArea({ sites: { [hostname]: { enabled, features } } })
  const session = createStorageArea({ pendingSiteEnable: { [hostname]: { hostname, features } } })
  let hasScript = false
  const executeScript = vi.fn(async () => {
    hasScript = true
    return []
  })
  const contains = vi.fn(async () => true)
  let origins = ['http://example.com/*', 'https://example.com/*']
  const remove = vi.fn(async ({ origins: removed }: { origins: string[] }) => {
    origins = origins.filter((origin) => !removed.includes(origin))
    contains.mockImplementation(async () => origins.length > 0)
    return true
  })
  const getAll = vi.fn(async () => ({ origins }))
  const sendMessage = vi.fn(async (_id: number, message: { enabled: boolean }) => {
    if (message.enabled && !hasScript) throw new Error('Receiving end does not exist')
    return { success: true }
  })
  const setBadgeText = vi.fn(async () => undefined)
  const setBadgeBackgroundColor = vi.fn(async () => undefined)
  let installed: (() => void) | undefined
  let permissionAdded: ((permissions: { origins?: string[] }) => void) | undefined
  let permissionRemoved: ((permissions: { origins?: string[] }) => void) | undefined
  let runtimeMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0] | undefined
  let committed: ((details: { frameId: number; tabId: number; url: string }) => void) | undefined

  vi.stubGlobal('chrome', {
    action: { setBadgeText, setBadgeBackgroundColor },
    permissions: {
      contains,
      getAll,
      remove,
      onRemoved: {
        addListener: (listener: typeof permissionRemoved) => {
          permissionRemoved = listener
        },
      },
      onAdded: {
        addListener: (listener: typeof permissionAdded) => {
          permissionAdded = listener
        },
      },
    },
    runtime: {
      getURL: () => 'chrome-extension://test/',
      onMessage: {
        addListener: (listener: typeof runtimeMessage) => {
          runtimeMessage = listener
        },
      },
      onInstalled: {
        addListener: (listener: typeof installed) => {
          installed = listener
        },
      },
    },
    scripting: { executeScript },
    storage: { onChanged: { addListener: vi.fn() }, session, sync },
    tabs: {
      get: vi.fn(),
      onActivated: { addListener: vi.fn() },
      onUpdated: { addListener: vi.fn() },
      query: vi.fn(async () => [{ id: 7 }, { id: 8 }]),
      sendMessage,
    },
    webNavigation: {
      getAllFrames: vi.fn(async ({ tabId }: { tabId: number }) => [
        { frameId: 0, documentId, url: tabId === 7 ? url : 'https://unrelated.example/' },
      ]),
      onCommitted: {
        addListener: (listener: typeof committed) => {
          committed = listener
        },
      },
    },
  })
  await import('../src/background')
  if (!installed || !permissionAdded || !permissionRemoved || !runtimeMessage || !committed) {
    throw new Error('Background listeners were not registered')
  }
  return {
    sync,
    session,
    executeScript,
    contains,
    committed,
    setBadgeText,
    setBadgeBackgroundColor,
    installed,
    permissionAdded,
    permissionRemoved,
    sendMessage,
    remove,
    runtimeMessage,
    request: (message: Record<string, unknown>) =>
      new Promise((resolve) => runtimeMessage?.(message, optionsSender, resolve)),
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('background navigation', () => {
  const navigation = { frameId: 0, tabId: 7, url: `https://${hostname}/article` }

  it('injects into an enabled permitted site after navigation', async () => {
    const { committed, executeScript } = await setup(true)
    vi.useFakeTimers()

    committed(navigation)
    await vi.runAllTimersAsync()

    expect(executeScript).toHaveBeenCalledOnce()
    expect(executeScript).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: 7, documentIds: [documentId] },
        injectImmediately: true,
      }),
    )
  })

  it('does not inject into a disabled site', async () => {
    const { committed, executeScript, contains } = await setup(false)
    vi.useFakeTimers()

    committed(navigation)
    await vi.runAllTimersAsync()

    expect(contains).not.toHaveBeenCalled()
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('does not inject without persistent site access', async () => {
    const { committed, executeScript, contains } = await setup(true)
    contains.mockResolvedValue(false)
    vi.useFakeTimers()

    committed(navigation)
    await vi.runAllTimersAsync()

    expect(contains).toHaveBeenCalledWith({ origins: [`https://${hostname}/*`] })
    expect(executeScript).not.toHaveBeenCalled()
  })

  it.each([
    { message: 'Cannot access page', shouldLog: false },
    { message: 'No tab with id: 7', shouldLog: false },
    { message: 'Unexpected injection failure', shouldLog: true },
  ])('handles injection failure: $message', async ({ message, shouldLog }) => {
    const { committed, executeScript } = await setup(true)
    const error = new Error(message)
    executeScript.mockRejectedValueOnce(error)
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.useFakeTimers()

    committed(navigation)
    await vi.runAllTimersAsync()

    expect(executeScript).toHaveBeenCalledOnce()
    if (shouldLog) {
      expect(log).toHaveBeenCalledExactlyOnceWith(
        'Unexpected error injecting content script:',
        error,
      )
    } else {
      expect(log).not.toHaveBeenCalled()
    }
  })
})

describe('background reconciliation', () => {
  it('restores an enabled permitted tab after installation', async () => {
    const { installed, setBadgeText, setBadgeBackgroundColor, executeScript } = await setup(true)
    installed()
    await vi.waitFor(() => {
      expect(setBadgeText).toHaveBeenCalledWith({ text: '✓', tabId: 7 })
      expect(setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#46a758', tabId: 7 })
      expect(executeScript).toHaveBeenCalled()
    })
  })

  it('finishes pending enablement after permission is granted without a popup', async () => {
    const { permissionAdded, sync, session, executeScript, setBadgeText } = await setup()
    permissionAdded({ origins: ['http://example.com/*', 'https://example.com/*'] })
    await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(1))
    expect(await getSiteConfig(hostname, sync)).toEqual({ enabled: true, features })
    expect(session.snapshot()).toEqual({ pendingSiteEnable: {} })
    expect(sync.set).toHaveBeenCalledTimes(1)
    expect(setBadgeText).toHaveBeenCalledWith({ text: '✓', tabId: 7 })
  })

  it('cleans up live mutations and the badge after access is removed without injecting', async () => {
    const { contains, executeScript, permissionRemoved, sendMessage, setBadgeText, sync } =
      await setup(true)
    contains.mockResolvedValue(false)
    permissionRemoved({ origins: ['https://example.com/*'] })
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        7,
        {
          action: 'toggleSite',
          hostname,
          enabled: false,
          features,
        },
        { documentId },
      ),
    )
    expect(executeScript).not.toHaveBeenCalled()
    expect(setBadgeText).toHaveBeenCalledExactlyOnceWith({ text: '', tabId: 7 })
    expect(sync.set).not.toHaveBeenCalled()
  })

  it('pauses already-open documents and ignores a late enable completion', async () => {
    const { request, sync, session, remove, executeScript, sendMessage } = await setup(true)
    await session.set({ pendingSiteEnable: { [hostname]: { hostname, features, attempt: 'old' } } })
    expect(await request({ action: 'pauseSiteAccess', hostname })).toMatchObject({ ok: true })
    expect(await request({ action: 'finishPersistentEnable', hostname, attempt: 'old' })).toEqual({
      ok: true,
      enabled: false,
    })
    expect(sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'toggleSite', hostname, enabled: false, features },
      { documentId },
    )
    expect(executeScript).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(await getSiteConfig(hostname, sync)).toEqual({ enabled: false, features })
  })

  it('keeps saved settings on revocation and tells the user when cleanup is unconfirmed', async () => {
    const { request, sync, sendMessage, remove, executeScript } = await setup(true)
    sendMessage.mockRejectedValue(new Error('Could not establish connection'))
    expect(await request({ action: 'revokeSiteAccess', hostname })).toEqual({
      ok: true,
      message:
        'Revoked access to example.com on this device. Reload any pages that still show changes.',
    })
    expect(remove).toHaveBeenCalledExactlyOnceWith({
      origins: ['http://example.com/*', 'https://example.com/*'],
    })
    expect(executeScript).not.toHaveBeenCalled()
    expect(await getSiteConfig(hostname, sync)).toEqual({ enabled: true, features })
  })

  it('does not restore cached fixes when the synced setting is on but access was revoked', async () => {
    const { runtimeMessage, contains } = await setup(true)
    contains.mockResolvedValue(false)
    const response = await new Promise((resolve) => {
      expect(
        runtimeMessage(
          { action: 'restoreCachedPage' },
          { url, tab: { id: 7 } as chrome.tabs.Tab, frameId: 0 },
          resolve,
        ),
      ).toBe(true)
    })
    expect(response).toEqual({ features: null })
  })

  it('rejects management requests from a normal web page', async () => {
    const { runtimeMessage, remove } = await setup(true)
    const respond = vi.fn()
    expect(
      runtimeMessage({ action: 'revokeSiteAccess', hostname }, { url }, respond),
    ).toBeUndefined()
    expect(remove).not.toHaveBeenCalled()
    expect(respond).not.toHaveBeenCalled()
  })

  it('retains pending state and avoids injection when finalization fails', async () => {
    const { permissionAdded, sync, session, executeScript } = await setup()
    const error = new Error('sync unavailable')
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    sync.set.mockRejectedValue(error)
    permissionAdded({ origins: ['https://example.com/*'] })
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith('Error finalizing granted site permissions:', error),
    )
    expect(session.snapshot()).toEqual({
      pendingSiteEnable: { [hostname]: { hostname, features } },
    })
    expect(executeScript).not.toHaveBeenCalled()
  })
})
