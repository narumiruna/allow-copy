import { executeInstallContentScript } from './content/install-content-script'
import { parseSupportedHostname, shouldLogBackgroundInjectionError } from './lib/extension-logic'
import { pauseSite, revokeSite } from './lib/site-access'
import {
  finalizePendingSiteEnables,
  getHostnamesFromOrigins,
  getPendingSiteEnable,
} from './lib/site-enablement'
import { applySiteMutation, isSiteMutation } from './lib/site-mutations'
import {
  getPermissionOriginsForHostname,
  hasPersistentSiteAccessForUrl,
} from './lib/site-permissions'
import { getSiteConfig, migrateStorage } from './lib/storage'

let queue: Promise<unknown> = Promise.resolve()

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work)
  queue = result.catch(() => undefined)
  return result
}

function handleEvent(work: () => Promise<unknown>, errorMessage: string): void {
  void enqueue(work).catch((error) => {
    if (!(error instanceof Error) || !error.message.includes('No tab with id')) {
      console.error(errorMessage, error)
    }
  })
}

async function reconcileTab(tabId: number, hostnames?: ReadonlySet<string>): Promise<boolean> {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? []
  const top = frames.find((frame) => frame.frameId === 0)
  const hostname = parseSupportedHostname(top?.url)
  if (hostnames && !frames.some(({ url }) => hostnames.has(parseSupportedHostname(url) ?? '')))
    return true
  if (!top || !hostname) {
    await chrome.action.setBadgeText({ text: '', tabId })
    return true
  }

  const configs = new Map([[hostname, getSiteConfig(hostname)]])
  const config = await configs.get(hostname)
  const enabled = !!config?.enabled && (await hasPersistentSiteAccessForUrl(top.url))
  await chrome.action.setBadgeText({ text: enabled ? '✓' : '', tabId })
  if (enabled) await chrome.action.setBadgeBackgroundColor({ color: '#46a758', tabId })

  const reconciled = await Promise.all(
    frames.map(async (frame) => {
      const frameHost = parseSupportedHostname(frame.url)
      if (!frameHost) return true
      const read = configs.get(frameHost) ?? getSiteConfig(frameHost)
      configs.set(frameHost, read)
      const { enabled: saved, features } = await read
      const apply =
        frame.frameId === 0
          ? enabled
          : enabled && saved && (await hasPersistentSiteAccessForUrl(frame.url))
      const notify = async () => {
        try {
          const response = await chrome.tabs.sendMessage(
            tabId,
            {
              action: 'toggleSite',
              hostname: frameHost,
              enabled: apply,
              features,
            },
            { documentId: frame.documentId },
          )
          return response?.success === true
        } catch {
          return false
        }
      }
      if (await notify()) return true
      if (!apply) return false
      try {
        await executeInstallContentScript(tabId, frame.documentId)
      } catch (error) {
        if (shouldLogBackgroundInjectionError(error))
          console.error('Unexpected error injecting content script:', error)
        return false
      }
      return notify()
    }),
  )
  return reconciled.every(Boolean)
}

async function reconcileTabs(hostnames?: ReadonlySet<string>): Promise<boolean> {
  const tabs = await chrome.tabs.query({})
  const results = await Promise.all(
    tabs.flatMap(({ id }) =>
      id === undefined ? [] : [reconcileTab(id, hostnames).catch(() => false)],
    ),
  )
  return results.every(Boolean)
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  handleEvent(() => reconcileTab(tabId), 'Error updating active tab:')
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    handleEvent(() => reconcileTab(tabId), 'Error updating tab:')
  }
})

chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace !== 'sync' || !changes.sites) return
  handleEvent(() => reconcileTabs(), 'Error responding to storage changes:')
})

chrome.permissions.onAdded.addListener(({ origins = [] }) => {
  handleEvent(async () => {
    const granted = await chrome.permissions.getAll()
    await finalizePendingSiteEnables(origins.filter((origin) => granted.origins?.includes(origin)))
    await reconcileTabs(new Set(getHostnamesFromOrigins(origins)))
  }, 'Error finalizing granted site permissions:')
})

chrome.permissions.onRemoved.addListener(({ origins = [] }) => {
  if (origins.length === 0) return
  const hostnames = new Set(getHostnamesFromOrigins(origins))
  handleEvent(
    () => reconcileTabs(hostnames.size ? hostnames : undefined),
    'Error reconciling removed permissions:',
  )
})

chrome.webNavigation.onCommitted.addListener(({ frameId, tabId, url }) => {
  if (frameId !== 0 || !parseSupportedHostname(url)) return
  handleEvent(() => reconcileTab(tabId), 'Error handling navigation:')
})

chrome.runtime.onInstalled.addListener(() => {
  handleEvent(async () => {
    await migrateStorage()
    await reconcileTabs()
  }, 'Error initializing extension:')
})

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return
  const { action, hostname, attempt, tabId } = message as Record<string, unknown>
  if (action === 'restoreCachedPage') {
    const url = sender.url
    const frameHost = parseSupportedHostname(url)
    const id = sender.tab?.id
    if (!url || !frameHost || typeof id !== 'number') return
    const read = async () => {
      if (sender.frameId !== 0) {
        const top = await chrome.webNavigation.getFrame({ tabId: id, frameId: 0 })
        const topHost = parseSupportedHostname(top?.url)
        if (
          !top ||
          !topHost ||
          !(await getSiteConfig(topHost)).enabled ||
          !(await hasPersistentSiteAccessForUrl(top.url))
        )
          return null
      }
      const config = await getSiteConfig(frameHost)
      return config.enabled && (await hasPersistentSiteAccessForUrl(url)) ? config.features : null
    }
    void read().then(
      (features) => sendResponse({ features }),
      () => sendResponse({ features: null }),
    )
    return true
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return
  if (typeof hostname !== 'string' || !getPermissionOriginsForHostname(hostname).length) return

  if (isSiteMutation(message)) {
    void enqueue(() => applySiteMutation(message)).then(
      () => sendResponse({ ok: true }),
      (error) =>
        sendResponse({
          ok: false,
          message: error instanceof Error ? error.message : 'Could not save site setting',
        }),
    )
    return true
  }

  if (action === 'refreshPersistentSite' && typeof tabId === 'number') {
    void enqueue(() => reconcileTab(tabId, new Set([hostname]))).then(
      (ok) => sendResponse({ ok }),
      () => sendResponse({ ok: false }),
    )
    return true
  }

  if (action === 'finishPersistentEnable' && typeof attempt === 'string' && attempt) {
    void enqueue(async () => {
      const origins = getPermissionOriginsForHostname(hostname)
      if (!(await chrome.permissions.contains({ origins }))) return false
      const pending = await getPendingSiteEnable(hostname)
      if (pending?.attempt === attempt) await finalizePendingSiteEnables(origins)
      await reconcileTabs(new Set([hostname]))
      return (await getSiteConfig(hostname)).enabled
    }).then(
      (enabled) => sendResponse({ ok: true, enabled }),
      () => sendResponse({ ok: false }),
    )
    return true
  }

  if (action !== 'pauseSiteAccess' && action !== 'revokeSiteAccess') return
  void enqueue(async () => {
    const paused = action === 'pauseSiteAccess'
    let removed = false
    try {
      if (paused) await pauseSite(hostname)
      else removed = await revokeSite(hostname)
    } catch {
      await reconcileTabs(new Set([hostname])).catch(() => false)
      return {
        ok: false,
        message: `Could not confirm ${paused ? 'pause' : 'revocation'} for ${hostname}. Reload any pages that still show changes.`,
      }
    }
    const cleaned = await reconcileTabs(new Set([hostname])).catch(() => false)
    const reload = cleaned ? '' : ' Reload any pages that still show changes.'
    if (paused) return { ok: true, message: `Paused fixes for ${hostname}.${reload}` }
    if (removed)
      return { ok: true, message: `Revoked access to ${hostname} on this device.${reload}` }
    return { ok: false, message: `Chrome still grants some or all access to ${hostname}.${reload}` }
  }).then(sendResponse, () => sendResponse({ ok: false, message: 'Could not change site access.' }))
  return true
})
