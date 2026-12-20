import { afterEach, describe, expect, it, vi } from 'vitest'
import { getSiteAccessRows } from '../src/lib/site-access'
import { getPendingSiteEnable, setPendingSiteEnable } from '../src/lib/site-enablement'
import { DEFAULT_FEATURES, getSiteConfig } from '../src/lib/storage'
import { chromePopupApi } from '../src/popup/popup-controller'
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
  const prompt = vi.fn(async () => true)
  const getFrame = vi.fn(async ({ tabId }: { tabId: number }) => ({
    documentId,
    url: tabId === 7 ? url : 'https://unrelated.example/',
  }))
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

  let storageChanged: (changes: object, area: string) => void
  const request = (message: Record<string, unknown>) =>
    new Promise<unknown>((resolve) => {
      if (!runtimeMessage?.(message, optionsSender, resolve)) resolve(undefined)
    })

  vi.stubGlobal('chrome', {
    action: { setBadgeText, setBadgeBackgroundColor },
    permissions: {
      contains,
      request: prompt,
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
      sendMessage: request,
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
    storage: {
      onChanged: {
        addListener: (listener: typeof storageChanged) => {
          storageChanged = listener
        },
      },
      session,
      sync,
    },
    tabs: {
      get: vi.fn(),
      onActivated: { addListener: vi.fn() },
      onUpdated: { addListener: vi.fn() },
      query: vi.fn(async () => [{ id: 7 }, { id: 8 }]),
      sendMessage,
    },
    webNavigation: {
      getFrame,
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
    request,
    prompt,
    getFrame,
    async reconcile() {
      storageChanged({ sites: {} }, 'sync')
      await request({ action: 'refreshPersistentSite', tabId: 7, hostname })
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('overlapping popup and worker mutations', () => {
  const other = 'unrelated.example'
  const tab = { id: 7, url, documentId }

  it('rejects untrusted, malformed and mismatched popup mutations before writing', async () => {
    const { runtimeMessage, request, sync, session, executeScript, sendMessage, getFrame } =
      await setup(true)
    const message = { action: 'disablePersistentSite', hostname, tabId: 7, documentId, features }
    expect(runtimeMessage(message, { url }, vi.fn())).toBeUndefined()
    for (const invalid of [
      { ...message, hostname: '*' },
      { ...message, documentId: '' },
      { ...message, tabId: -1 },
      { ...message, features: { cursor: false } },
      { ...message, action: 'setPersistentFeatures', enabled: 'yes', previousFeatures: features },
      { action: 'beginPersistentEnable', hostname, features, attempt: '' },
      { action: 'cancelPersistentEnable', hostname },
    ]) {
      expect(await request(invalid)).toBeUndefined()
    }
    expect(getFrame).not.toHaveBeenCalled()
    expect(await request({ ...message, documentId: 'stale' })).toMatchObject({ ok: false })
    expect(await request({ ...message, tabId: 8 })).toMatchObject({ ok: false })
    getFrame.mockResolvedValueOnce({ url: 'chrome://settings/', documentId })
    expect(await request(message)).toMatchObject({ ok: false })
    expect(sync.set).not.toHaveBeenCalled()
    expect(session.set).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    expect(executeScript).not.toHaveBeenCalled()
  })

  it.each(['storage', 'message'])(
    'finishes rollback after a %s error before the next edit',
    async (failure) => {
      const { sync, sendMessage } = await setup(true)
      const error = new Error('disable failed')
      if (failure === 'storage') sync.set.mockRejectedValueOnce(error)
      else sendMessage.mockRejectedValueOnce(error)
      const disable = chromePopupApi.setEnabled(tab, hostname, false, features)
      const edit = chromePopupApi.setFeatures(
        { id: 8, url: 'https://unrelated.example/', documentId },
        other,
        false,
        DEFAULT_FEATURES,
        features,
      )
      await expect(disable).rejects.toThrow(error.message)
      await edit
      expect(await getSiteConfig(hostname)).toEqual({ enabled: true, features })
      expect(await getSiteConfig(other)).toEqual({ enabled: false, features })
      expect(sendMessage).toHaveBeenLastCalledWith(
        7,
        { action: 'toggleSite', hostname, enabled: true, features },
        { documentId },
      )
      expect(sync.set.mock.calls.at(-2)?.[0].sites).not.toHaveProperty([other])
      expect(sync.set.mock.calls.at(-1)?.[0].sites).toHaveProperty([other])
    },
  )

  it('does not send a live edit for a stale enabled popup after a pause', async () => {
    const { request, sendMessage } = await setup(true)
    await request({ action: 'pauseSiteAccess', hostname })
    sendMessage.mockClear()
    await chromePopupApi.setFeatures(tab, hostname, true, features, DEFAULT_FEATURES)
    expect(await getSiteConfig(hostname)).toEqual({ enabled: false, features: DEFAULT_FEATURES })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it.each(['edit', 'pause'])('keeps both changes when %s writes first', async (first) => {
    const { sync, request, reconcile, sendMessage, setBadgeText } = await setup(true)
    await sync.set({ sites: { [hostname]: { enabled: true, features, future: 42 } } })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const write = sync.set.getMockImplementation()
    if (!write) throw Error('Missing storage fake')
    sync.set.mockImplementationOnce(async (items) => {
      entered.resolve()
      await release.promise
      await write(items)
    })
    const edit = () =>
      chromePopupApi.setFeatures(
        { id: 8, url: 'https://unrelated.example/', documentId },
        other,
        false,
        DEFAULT_FEATURES,
        features,
      )
    const pause = () => request({ action: 'pauseSiteAccess', hostname })
    const one = first === 'edit' ? edit() : pause()
    await entered.promise
    const two = first === 'edit' ? pause() : edit()
    // Allow all runnable promise jobs to drain while the first write is still suspended.
    await new Promise((resolve) => setImmediate(resolve))
    release.resolve()
    const results = await Promise.all([one, two])
    expect(results[first === 'edit' ? 1 : 0]).toMatchObject({ ok: true })
    await reconcile()
    expect(await getSiteConfig(other)).toEqual({ enabled: false, features })
    expect(sync.snapshot().sites).toMatchObject({
      [hostname]: { enabled: false, features, future: 42 },
    })
    expect(await getSiteAccessRows()).toContainEqual({
      hostname,
      enabled: false,
      origins: ['http://example.com/*', 'https://example.com/*'],
    })
    expect(setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: '' })
    expect(sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({ enabled: false }), {
      documentId,
    })
    expect(sendMessage).not.toHaveBeenCalledWith(7, expect.objectContaining({ enabled: true }), {
      documentId,
    })
  })

  it.each(['during cleanup', 'before cleanup', 'after cleanup'])(
    'keeps a new attempt started %s',
    async (order) => {
      const { session, sync, prompt, contains, permissionAdded, request } = await setup()
      contains.mockResolvedValue(false)
      await setPendingSiteEnable(other, features, session, 'other')
      const firstPrompt = Promise.withResolvers<boolean>()
      const started = Promise.withResolvers<void>()
      const firstRead = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const secondPrompt = Promise.withResolvers<boolean>()
      const secondStarted = Promise.withResolvers<void>()
      prompt
        .mockImplementationOnce(async () => {
          started.resolve()
          return firstPrompt.promise
        })
        .mockImplementationOnce(async () => {
          secondStarted.resolve()
          return secondPrompt.promise
        })
      const begin = () => chromePopupApi.setEnabled(tab, hostname, true, features)
      const old = chromePopupApi.setEnabled(tab, hostname, true, DEFAULT_FEATURES)
      await started.promise
      const token = (await getPendingSiteEnable(hostname))?.attempt
      expect(token).toBeTruthy()
      let next: ReturnType<typeof begin> | undefined
      if (order === 'during cleanup') {
        session.get.mockImplementationOnce(async () => {
          const snapshot = session.snapshot()
          firstRead.resolve()
          await resume.promise
          return snapshot
        })
        firstPrompt.resolve(false)
        await firstRead.promise
        next = begin()
        await new Promise((resolve) => setImmediate(resolve))
        resume.resolve()
      } else if (order === 'before cleanup') {
        next = begin()
        await secondStarted.promise
        firstPrompt.reject(new Error('denied'))
      } else firstPrompt.resolve(false)
      if (order === 'before cleanup') await expect(old).rejects.toThrow('denied')
      else expect(await old).toEqual({ enabled: false, permissionDenied: true })
      next ??= begin()
      await secondStarted.promise
      const pending = await getPendingSiteEnable(hostname)
      expect(pending).toMatchObject({ features, attempt: expect.any(String) })
      expect(pending?.attempt).not.toBe(token)
      contains.mockResolvedValue(true)
      await request({ action: 'finishPersistentEnable', hostname, attempt: token })
      expect(await getPendingSiteEnable(hostname)).toEqual(pending)
      if (order !== 'after cleanup')
        permissionAdded({ origins: ['https://example.com/*', 'http://example.com/*'] })
      secondPrompt.resolve(true)
      expect(await next).toEqual({ enabled: true, permissionDenied: false })
      if (order === 'after cleanup') {
        permissionAdded({ origins: ['https://example.com/*', 'http://example.com/*'] })
        await request({ action: 'refreshPersistentSite', hostname, tabId: 7 })
      }
      expect(await getSiteConfig(hostname)).toEqual({ enabled: true, features })
      expect(sync.set).toHaveBeenCalledTimes(1)
      expect(await getPendingSiteEnable(hostname)).toBeNull()
      expect(await getPendingSiteEnable(other)).toMatchObject({ attempt: 'other' })
    },
  )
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
