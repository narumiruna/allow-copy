import { executeInstallContentScript } from '../content/install-content-script'
import {
  FEATURE_KEYS,
  type FeatureSettings,
  type SiteDocument,
  type SiteMutation,
} from '../types/extension'
import { parseSupportedHostname } from './extension-logic'
import { clearPendingSiteEnable, setPendingSiteEnable } from './site-enablement'
import { hasPersistentSiteAccessForUrl } from './site-permissions'
import { getSiteConfig, setSiteConfig } from './storage'

function isFeatureSettings(value: unknown): value is FeatureSettings {
  return (
    typeof value === 'object' &&
    value !== null &&
    FEATURE_KEYS.every(
      (key) => Object.hasOwn(value, key) && typeof Reflect.get(value, key) === 'boolean',
    )
  )
}

export function isSiteMutation(message: object): message is SiteMutation {
  const { action, hostname, attempt, tabId, documentId, features, enabled, previousFeatures } =
    message as Record<string, unknown>
  if (typeof hostname !== 'string') return false
  if (action === 'beginPersistentEnable' || action === 'cancelPersistentEnable') {
    return (
      typeof attempt === 'string' &&
      attempt.length > 0 &&
      (action === 'cancelPersistentEnable' || isFeatureSettings(features))
    )
  }
  if (action !== 'disablePersistentSite' && action !== 'setPersistentFeatures') return false
  return (
    typeof tabId === 'number' &&
    Number.isSafeInteger(tabId) &&
    tabId > 0 &&
    typeof documentId === 'string' &&
    documentId.length > 0 &&
    isFeatureSettings(features) &&
    (action === 'disablePersistentSite' ||
      (typeof enabled === 'boolean' && isFeatureSettings(previousFeatures)))
  )
}

async function notify(
  { tabId, documentId }: SiteDocument,
  url: string,
  message: {
    action: 'toggleSite' | 'updateFeatures'
    hostname: string
    features: FeatureSettings
    enabled?: boolean
  },
): Promise<void> {
  const send = () => chrome.tabs.sendMessage(tabId, message, { documentId })
  try {
    await send()
  } catch (error) {
    if (message.enabled === false || !(await hasPersistentSiteAccessForUrl(url))) throw error
    await executeInstallContentScript(tabId, documentId)
    await send()
  }
}

// Run the entire read, write and possible rollback in one background queue job.
export async function applySiteMutation(request: SiteMutation): Promise<void> {
  const { hostname } = request
  if (request.action === 'beginPersistentEnable') {
    return setPendingSiteEnable(hostname, request.features, undefined, request.attempt)
  }
  if (request.action === 'cancelPersistentEnable') {
    return clearPendingSiteEnable(hostname, undefined, request.attempt)
  }

  const frame = await chrome.webNavigation.getFrame({ tabId: request.tabId, frameId: 0 })
  if (
    !frame ||
    frame.documentId !== request.documentId ||
    parseSupportedHostname(frame.url) !== hostname
  ) {
    throw new Error('Page changed')
  }
  const disable = request.action === 'disablePersistentSite'
  if (disable) await clearPendingSiteEnable(hostname)
  const config = await getSiteConfig(hostname)
  const live =
    !disable &&
    request.enabled &&
    config.enabled &&
    (await hasPersistentSiteAccessForUrl(frame.url))
  const { features } = request
  try {
    await setSiteConfig(hostname, disable ? { enabled: false } : { ...config, features })
    if (disable)
      await notify(request, frame.url, { action: 'toggleSite', hostname, enabled: false, features })
    else if (live)
      await notify(request, frame.url, { action: 'updateFeatures', hostname, features })
  } catch (error) {
    const previous = disable ? config : { ...config, features: request.previousFeatures }
    try {
      await setSiteConfig(hostname, previous)
    } catch (rollbackError) {
      console.error('Failed to roll back site configuration:', rollbackError)
    }
    if (
      disable &&
      (!previous.enabled || (await hasPersistentSiteAccessForUrl(frame.url).catch(() => false)))
    ) {
      await notify(request, frame.url, { action: 'toggleSite', hostname, ...previous }).catch(
        () => undefined,
      )
    } else if (live) {
      await notify(request, frame.url, {
        action: 'updateFeatures',
        hostname,
        features: previous.features,
      }).catch(() => undefined)
    }
    throw error
  }
}
