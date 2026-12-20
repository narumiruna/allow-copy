import { afterEach, describe, expect, it, vi } from 'vitest'
import { getPendingSiteEnable, setPendingSiteEnable } from '../src/lib/site-enablement'
import { applySiteMutation, isSiteMutation } from '../src/lib/site-mutations'
import { DEFAULT_FEATURES, getSiteConfig } from '../src/lib/storage'
import { chromePopupApi } from '../src/popup/popup-controller'
import type { SiteConfig } from '../src/types/extension'
import { createStorageArea } from './helpers/storage'

const hostname = 'example.com'
const activeTab = { id: 7, url: `https://${hostname}/article` }
const tab = { ...activeTab, documentId: 'article-document' }
const targetDocument = { documentId: tab.documentId }
const localOrigin = `https://${hostname}/*`
const siteOrigins = [`http://${hostname}/*`, localOrigin]
const features = { ...DEFAULT_FEATURES, cursor: false }
const previousConfig = { enabled: false, features }

function setup(config: SiteConfig = previousConfig) {
  const sync = createStorageArea({ sites: { [hostname]: config } })
  const session = createStorageArea()
  const local = createStorageArea()
  const sendMessage = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
    success: true,
  }))
  const finish = vi.fn(async (): Promise<unknown> => ({ ok: true, enabled: true }))
  const runtimeMessage = vi.fn(async (message: object) => {
    if (!isSiteMutation(message)) return finish()
    await applySiteMutation(message)
    return { ok: true }
  })
  const openOptionsPage = vi.fn(async () => undefined)
  const executeScript = vi.fn(async () => [])
  const contains = vi.fn(async () => false)
  const request = vi.fn(async () => true)
  const getFrame = vi.fn(async (_details: { tabId: number; frameId: number }) => ({
    url: tab.url,
    documentId: tab.documentId,
  }))
  vi.stubGlobal('window', { location: { search: '' } })
  vi.stubGlobal('chrome', {
    storage: { sync, session, local },
    permissions: { contains, request },
    runtime: { sendMessage: runtimeMessage, openOptionsPage },
    scripting: { executeScript },
    tabs: { query: vi.fn(async () => [activeTab]), sendMessage },
    webNavigation: { getFrame },
  })
  return {
    sync,
    session,
    local,
    sendMessage,
    runtimeMessage,
    finish,
    openOptionsPage,
    executeScript,
    contains,
    request,
    getFrame,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('popup controller mutations', () => {
  it('saves pending features before requesting access and delegates finalization to the runtime handler', async () => {
    const { request, runtimeMessage, sync, sendMessage } = setup()
    request.mockImplementation(async () => {
      expect(await getPendingSiteEnable(hostname)).toEqual({
        hostname,
        features,
        attempt: expect.any(String),
      })
      expect(await getSiteConfig(hostname)).toEqual(previousConfig)
      expect(runtimeMessage).toHaveBeenCalledExactlyOnceWith({
        action: 'beginPersistentEnable',
        hostname,
        features,
        attempt: expect.any(String),
      })
      return true
    })

    await expect(chromePopupApi.setEnabled(tab, hostname, true, features)).resolves.toEqual({
      enabled: true,
      permissionDenied: false,
    })

    const pending = await getPendingSiteEnable(hostname)
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: siteOrigins })
    expect(runtimeMessage).toHaveBeenCalledTimes(2)
    expect(runtimeMessage).toHaveBeenLastCalledWith({
      action: 'finishPersistentEnable',
      hostname,
      attempt: pending?.attempt,
    })
    // The mocked handler does not finalize storage or update tabs. Background tests cover that work.
    expect(sync.set).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('uses the finalizer result without re-requesting existing access', async () => {
    const { contains, request, runtimeMessage, finish } = setup()
    contains.mockResolvedValue(true)
    finish.mockResolvedValueOnce({ ok: true, enabled: false })

    await expect(chromePopupApi.setEnabled(tab, hostname, true, features)).resolves.toEqual({
      enabled: false,
      permissionDenied: false,
    })
    expect(contains).toHaveBeenCalledExactlyOnceWith({ origins: siteOrigins })
    expect(request).not.toHaveBeenCalled()
    expect(runtimeMessage).toHaveBeenLastCalledWith({
      action: 'finishPersistentEnable',
      hostname,
      attempt: expect.any(String),
    })
  })

  it('preserves the stored features when disabling a stale popup and clears pending state', async () => {
    const { request, sendMessage } = setup({ enabled: true, features })
    await setPendingSiteEnable(hostname, features)
    await chromePopupApi.setEnabled(tab, hostname, false, DEFAULT_FEATURES)

    expect(await getSiteConfig(hostname)).toEqual({ enabled: false, features })
    expect(await getPendingSiteEnable(hostname)).toBeNull()
    expect(request).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      tab.id,
      { action: 'toggleSite', hostname, enabled: false, features: DEFAULT_FEATURES },
      targetDocument,
    )
  })

  it('preserves features changed while clearing pending state before disabling', async () => {
    const { sync, session } = setup({ enabled: true, features: DEFAULT_FEATURES })
    await setPendingSiteEnable(hostname, DEFAULT_FEATURES)
    const clear = session.set.getMockImplementation()
    if (!clear) throw new Error('Storage fake must implement set')
    session.set.mockImplementationOnce(async (items) => {
      await sync.set({ sites: { [hostname]: { enabled: true, features } } })
      await clear(items)
    })

    await chromePopupApi.setEnabled(tab, hostname, false, DEFAULT_FEATURES)
    expect(await getSiteConfig(hostname)).toEqual({ enabled: false, features })
  })

  it('preserves the features seen by the disable write when sync changes between reads', async () => {
    const { sync } = setup({ enabled: true, features })
    let latestFeatures = features
    // Each read sees a newer sync update, including the read used to merge the write.
    sync.get.mockImplementation(async () => {
      latestFeatures = { ...latestFeatures, cursor: !latestFeatures.cursor }
      return { sites: { [hostname]: { enabled: true, features: latestFeatures } } }
    })

    await chromePopupApi.setEnabled(tab, hostname, false, DEFAULT_FEATURES)

    expect(sync.snapshot()).toEqual({
      sites: { [hostname]: { enabled: false, features: latestFeatures } },
    })
  })

  it('clears pending state without saving or notifying the document when access is denied', async () => {
    const { request, sync, sendMessage, runtimeMessage } = setup()
    request.mockResolvedValue(false)
    await expect(chromePopupApi.setEnabled(tab, hostname, true, features)).resolves.toEqual({
      enabled: false,
      permissionDenied: true,
    })
    expect(await getPendingSiteEnable(hostname)).toBeNull()
    expect(sync.set).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    expect(runtimeMessage).toHaveBeenCalledTimes(2)
    expect(runtimeMessage).toHaveBeenLastCalledWith({
      action: 'cancelPersistentEnable',
      hostname,
      attempt: expect.any(String),
    })
  })

  it('clears pending state when the permission API throws', async () => {
    const { request, sync, runtimeMessage } = setup()
    const error = new Error('permission request failed')
    request.mockRejectedValue(error)
    await expect(chromePopupApi.setEnabled(tab, hostname, true, features)).rejects.toBe(error)
    expect(await getPendingSiteEnable(hostname)).toBeNull()
    expect(sync.set).not.toHaveBeenCalled()
    expect(runtimeMessage).toHaveBeenCalledTimes(2)
    expect(runtimeMessage).toHaveBeenLastCalledWith({
      action: 'cancelPersistentEnable',
      hostname,
      attempt: expect.any(String),
    })
  })

  it('does not request access if pending state cannot be saved', async () => {
    const { session, request, sync, runtimeMessage } = setup()
    session.set.mockRejectedValueOnce(new Error('session write failed'))
    await expect(chromePopupApi.setEnabled(tab, hostname, true, features)).rejects.toThrow(
      'session write failed',
    )
    expect(request).not.toHaveBeenCalled()
    expect(sync.set).not.toHaveBeenCalled()
    expect(runtimeMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ action: 'beginPersistentEnable' }),
    )
  })

  it('reports a failed runtime finalization without writing config or clearing the pending attempt', async () => {
    const { finish, sync, sendMessage } = setup()
    finish.mockResolvedValueOnce({ ok: false })

    await expect(chromePopupApi.setEnabled(tab, hostname, true, features)).rejects.toThrow(
      'Could not save site setting',
    )
    expect(await getPendingSiteEnable(hostname)).toEqual({
      hostname,
      features,
      attempt: expect.any(String),
    })
    expect(sync.set).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it.each(['storage', 'message'] as const)(
    'rolls back a disable after a %s failure',
    async (failure) => {
      const savedConfig = { enabled: true, features }
      const { sync, sendMessage, contains, executeScript } = setup(savedConfig)
      contains.mockResolvedValue(true)
      const error = new Error('save failed')
      if (failure === 'storage') sync.set.mockRejectedValueOnce(error)
      else sendMessage.mockRejectedValueOnce(error)

      await expect(chromePopupApi.setEnabled(tab, hostname, false, DEFAULT_FEATURES)).rejects.toBe(
        error,
      )
      expect(await getSiteConfig(hostname)).toEqual(savedConfig)
      expect(sendMessage).toHaveBeenLastCalledWith(
        tab.id,
        { action: 'toggleSite', hostname, ...savedConfig },
        targetDocument,
      )
      expect(executeScript).not.toHaveBeenCalled()
    },
  )

  it.each([false, true])('updates features without changing stored enabled=%s', async (enabled) => {
    const { contains, sendMessage } = setup({ enabled, features: DEFAULT_FEATURES })
    contains.mockResolvedValue(true)

    await chromePopupApi.setFeatures(tab, hostname, enabled, DEFAULT_FEATURES, features)

    expect(await getSiteConfig(hostname)).toEqual({ enabled, features })
    if (enabled) {
      expect(contains).toHaveBeenCalledExactlyOnceWith({ origins: [localOrigin] })
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
        tab.id,
        { action: 'updateFeatures', hostname, features },
        targetDocument,
      )
    } else {
      expect(sendMessage).not.toHaveBeenCalled()
    }
  })

  it('reinjects into the same document and retries a failed live feature update', async () => {
    const { contains, sendMessage, executeScript } = setup({
      enabled: true,
      features: DEFAULT_FEATURES,
    })
    contains.mockResolvedValue(true)
    sendMessage.mockRejectedValueOnce(new Error('receiving end does not exist'))

    await chromePopupApi.setFeatures(tab, hostname, true, DEFAULT_FEATURES, features)

    expect(executeScript).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ target: { tabId: tab.id, documentIds: [tab.documentId] } }),
    )
    const update = [tab.id, { action: 'updateFeatures', hostname, features }, targetDocument]
    expect(sendMessage.mock.calls).toEqual([update, update])
    expect(await getSiteConfig(hostname)).toEqual({ enabled: true, features })
  })

  it.each(['storage', 'message'] as const)(
    'rolls back features after a %s failure',
    async (failure) => {
      const { sync, contains, sendMessage } = setup({ enabled: true, features: DEFAULT_FEATURES })
      contains.mockResolvedValue(true)
      const error = new Error('feature save failed')
      if (failure === 'storage') sync.set.mockRejectedValueOnce(error)
      else sendMessage.mockRejectedValueOnce(error).mockRejectedValueOnce(error)

      await expect(
        chromePopupApi.setFeatures(tab, hostname, true, DEFAULT_FEATURES, features),
      ).rejects.toBe(error)
      expect(await getSiteConfig(hostname)).toEqual({ enabled: true, features: DEFAULT_FEATURES })
      expect(sendMessage).toHaveBeenLastCalledWith(
        tab.id,
        { action: 'updateFeatures', hostname, features: DEFAULT_FEATURES },
        targetDocument,
      )
    },
  )

  it.each([
    { enabled: false, localAccess: true },
    { enabled: true, localAccess: false },
  ])(
    'saves features without messaging when popup enabled=$enabled and local access=$localAccess',
    async ({ enabled, localAccess }) => {
      const { contains, sendMessage } = setup({ enabled: true, features: DEFAULT_FEATURES })
      contains.mockResolvedValue(localAccess)

      await chromePopupApi.setFeatures(tab, hostname, enabled, DEFAULT_FEATURES, features)

      expect(await getSiteConfig(hostname)).toEqual({ enabled: true, features })
      expect(sendMessage).not.toHaveBeenCalled()
    },
  )

  it('rolls back to the popup feature snapshot without changing the stored enabled flag', async () => {
    const { sync, sendMessage } = setup({ enabled: true, features })
    sync.set.mockRejectedValueOnce(new Error('save failed'))
    await expect(
      chromePopupApi.setFeatures(tab, hostname, false, DEFAULT_FEATURES, features),
    ).rejects.toThrow('save failed')
    expect(await getSiteConfig(hostname)).toEqual({ enabled: true, features: DEFAULT_FEATURES })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('preserves the original error even when storage and message rollback also fail', async () => {
    const { sync, contains, sendMessage } = setup({ enabled: true, features: DEFAULT_FEATURES })
    contains.mockResolvedValue(true)
    const error = new Error('original save failure')
    sync.set.mockRejectedValue(error)
    sendMessage.mockRejectedValue(new Error('rollback message failed'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(
      chromePopupApi.setFeatures(tab, hostname, true, DEFAULT_FEATURES, features),
    ).rejects.toBe(error)
    expect(log).toHaveBeenCalledWith('Failed to roll back site configuration:', error)
    expect(sendMessage).toHaveBeenCalledWith(
      tab.id,
      { action: 'updateFeatures', hostname, features: DEFAULT_FEATURES },
      targetDocument,
    )
  })
})

describe('popup controller load', () => {
  it.each([false, true])(
    'uses local access %s to show live status without changing saved preferences',
    async (localAccess) => {
      const config = { enabled: true, features }
      const { contains, sync, runtimeMessage, sendMessage, executeScript } = setup(config)
      contains.mockResolvedValue(localAccess)

      await expect(chromePopupApi.load()).resolves.toMatchObject({
        kind: 'ready',
        tab,
        enabled: localAccess,
        features,
      })
      expect(contains).toHaveBeenCalledExactlyOnceWith({ origins: [localOrigin] })
      expect(executeScript).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ target: { tabId: tab.id, documentIds: [tab.documentId] } }),
      )
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
        tab.id,
        { action: 'getDetectionInfo' },
        targetDocument,
      )
      if (localAccess) {
        expect(runtimeMessage).toHaveBeenCalledExactlyOnceWith({
          action: 'refreshPersistentSite',
          hostname,
          tabId: tab.id,
        })
      } else {
        expect(runtimeMessage).not.toHaveBeenCalled()
      }
      expect(await getSiteConfig(hostname)).toEqual(config)
      expect(sync.set).not.toHaveBeenCalled()
    },
  )

  it('loads temporary features from the current document separately from saved features', async () => {
    const { sendMessage } = setup()
    sendMessage.mockResolvedValueOnce({ temporaryFeatures: { contextMenu: false } })

    await expect(chromePopupApi.load()).resolves.toMatchObject({
      kind: 'ready',
      tab,
      enabled: false,
      features,
      temporaryFeatures: { ...DEFAULT_FEATURES, contextMenu: false },
    })
  })
})

describe('popup controller page actions', () => {
  it('starts and stops temporary fixes in the same document without storage writes or persistent access', async () => {
    const {
      sync,
      session,
      local,
      sendMessage,
      runtimeMessage,
      contains,
      request,
      getFrame,
      executeScript,
    } = setup()
    sendMessage.mockResolvedValueOnce({ success: true, temporaryFeatures: { cursor: false } })

    await expect(chromePopupApi.setTemporary(tab, hostname, true, features)).resolves.toEqual(
      features,
    )
    await expect(chromePopupApi.setTemporary(tab, hostname, false, features)).resolves.toBeNull()

    const topFrame = { tabId: tab.id, frameId: 0 }
    expect(getFrame.mock.calls).toEqual([[topFrame], [topFrame]])
    expect(sendMessage.mock.calls).toEqual([
      [tab.id, { action: 'toggleTemporary', hostname, enabled: true, features }, targetDocument],
      [tab.id, { action: 'toggleTemporary', hostname, enabled: false, features }, targetDocument],
    ])
    expect(sync.set).not.toHaveBeenCalled()
    expect(session.set).not.toHaveBeenCalled()
    expect(local.set).not.toHaveBeenCalled()
    expect(contains).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    expect(runtimeMessage).not.toHaveBeenCalled()
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('does not toggle temporary fixes after a navigation to a new document at the same URL', async () => {
    const { getFrame, sendMessage, executeScript } = setup()
    getFrame.mockResolvedValueOnce({ url: tab.url, documentId: 'new-document' })

    await expect(chromePopupApi.setTemporary(tab, hostname, true, features)).rejects.toThrow(
      'Page changed',
    )

    expect(sendMessage).not.toHaveBeenCalled()
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('reports when the document does not confirm temporary changes', async () => {
    const { sendMessage } = setup()
    sendMessage.mockResolvedValueOnce(undefined)

    await expect(chromePopupApi.setTemporary(tab, hostname, true, features)).rejects.toThrow(
      'Could not apply temporary changes',
    )
  })

  it('opens the site access manager through Chrome', async () => {
    const { openOptionsPage } = setup()

    await chromePopupApi.openSiteAccess()

    expect(openOptionsPage).toHaveBeenCalledExactlyOnceWith()
  })
})
