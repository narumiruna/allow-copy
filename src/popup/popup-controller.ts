import { executeInstallContentScript } from '../content/install-content-script'
import { classifyPopupInjectionError, parseSupportedHttpUrl } from '../lib/extension-logic'
import { ensurePersistentSiteAccess, hasPersistentSiteAccessForUrl } from '../lib/site-permissions'
import { getSiteConfig, normalizeFeatures } from '../lib/storage'
import type {
  DetectionResults,
  FeatureSettings,
  RequestedTab,
  SiteDocument,
  SiteMutation,
} from '../types/extension'

const UI_STATE_KEY = 'uiState'

export interface ReadyPopupState {
  kind: 'ready'
  tab: RequestedTab
  hostname: string
  enabled: boolean
  features: FeatureSettings
  temporaryFeatures?: FeatureSettings | null
  detectionResults: DetectionResults | null
  advancedExpanded: boolean
}

export interface UnavailablePopupState {
  kind: 'unsupported' | 'error'
  siteName: string
  message: string
}

export type PopupLoadState = ReadyPopupState | UnavailablePopupState

export interface EnabledMutationResult {
  enabled: boolean
  permissionDenied: boolean
}

export interface PopupApi {
  load(): Promise<PopupLoadState>
  setEnabled(
    tab: RequestedTab,
    hostname: string,
    enabled: boolean,
    features: FeatureSettings,
  ): Promise<EnabledMutationResult>
  setFeatures(
    tab: RequestedTab,
    hostname: string,
    enabled: boolean,
    previousFeatures: FeatureSettings,
    nextFeatures: FeatureSettings,
  ): Promise<void>
  setAdvancedExpanded(expanded: boolean): Promise<void>
  setTemporary(
    tab: RequestedTab,
    hostname: string,
    enabled: boolean,
    features: FeatureSettings,
  ): Promise<FeatureSettings | null>
  openSiteAccess(): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDetectionResults(value: unknown): value is DetectionResults {
  if (!isRecord(value) || !isRecord(value.cssRestrictions) || !isRecord(value.jsRestrictions))
    return false
  return [
    value.cssRestrictions.userSelect,
    value.cssRestrictions.pointerEvents,
    value.cssRestrictions.cursor,
    value.jsRestrictions.contextmenu,
    value.jsRestrictions.selectstart,
    value.jsRestrictions.copy,
  ].every((item) => typeof item === 'boolean')
}

function getRequestedTab(): RequestedTab | null {
  try {
    const params = new URLSearchParams(window.location.search)
    const id = Number(params.get('tabId'))
    const url = params.get('url')
    return Number.isInteger(id) && id > 0 && url ? { id, url } : null
  } catch {
    return null
  }
}

async function getCurrentTab(): Promise<RequestedTab | null> {
  const requestedTab = getRequestedTab()
  if (requestedTab) {
    if (!parseSupportedHttpUrl(requestedTab.url)) return requestedTab
    try {
      const actualTab = await chrome.tabs.get(requestedTab.id)
      if (actualTab.url === requestedTab.url) return requestedTab
    } catch {
      // Fall back to the real active tab when a stale test URL is supplied.
    }
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return typeof tab?.id === 'number' && tab.url ? { id: tab.id, url: tab.url } : null
}

async function injectContentScript(tab: RequestedTab): Promise<void> {
  try {
    await executeInstallContentScript(tab.id, tab.documentId)
  } catch (error) {
    const classification = classifyPopupInjectionError(error)
    if (classification.shouldLog) console.error('Content script injection failed:', error)
    throw new Error(classification.error ?? 'Could not access this page')
  }
}

function sendToDocument(tab: RequestedTab, message: Record<string, unknown>): Promise<unknown> {
  return tab.documentId
    ? chrome.tabs.sendMessage(tab.id, message, { documentId: tab.documentId })
    : chrome.tabs.sendMessage(tab.id, message)
}

async function getPageInfo(tab: RequestedTab) {
  const response = await sendToDocument(tab, { action: 'getDetectionInfo' }).catch(() => null)
  return {
    detectionResults:
      isRecord(response) && isDetectionResults(response.detectionResults)
        ? response.detectionResults
        : null,
    temporaryFeatures:
      isRecord(response) && isRecord(response.temporaryFeatures)
        ? normalizeFeatures(response.temporaryFeatures)
        : null,
  }
}

async function getAdvancedExpanded(): Promise<boolean> {
  try {
    const result = await chrome.storage.sync.get([UI_STATE_KEY])
    const uiState = result[UI_STATE_KEY]
    return isRecord(uiState) && uiState.advancedExpanded === true
  } catch {
    return false
  }
}

function targetDocument(tab: RequestedTab): SiteDocument {
  if (!tab.documentId) throw new Error('Page changed')
  return { tabId: tab.id, documentId: tab.documentId }
}

async function mutateSite(message: SiteMutation): Promise<void> {
  const response = await chrome.runtime.sendMessage(message)
  if (response?.ok !== true) throw new Error(response?.message ?? 'Could not save site setting')
}

async function enablePersistently(
  hostname: string,
  features: FeatureSettings,
): Promise<EnabledMutationResult> {
  const attempt = crypto.randomUUID()
  await mutateSite({ action: 'beginPersistentEnable', hostname, attempt, features })
  const clearAttempt = () => mutateSite({ action: 'cancelPersistentEnable', hostname, attempt })
  let granted: boolean
  try {
    granted = await ensurePersistentSiteAccess(hostname)
  } catch (error) {
    await clearAttempt().catch(() => undefined)
    throw error
  }
  if (!granted) {
    await clearAttempt()
    return { enabled: false, permissionDenied: true }
  }
  const result = await chrome.runtime.sendMessage({
    action: 'finishPersistentEnable',
    hostname,
    attempt,
  })
  if (!result?.ok || typeof result.enabled !== 'boolean')
    throw new Error('Could not save site setting')
  return { enabled: result.enabled, permissionDenied: false }
}

export const chromePopupApi: PopupApi = {
  async load() {
    const tab = await getCurrentTab()
    if (!tab)
      return { kind: 'error', siteName: 'No active tab', message: 'Could not find the active tab' }
    const parsedUrl = parseSupportedHttpUrl(tab.url)
    if (!parsedUrl)
      return {
        kind: 'unsupported',
        siteName: 'Unsupported page',
        message: 'Not available on this page',
      }
    const hostname = parsedUrl.hostname
    const config = await getSiteConfig(hostname)
    const enabled = config.enabled && (await hasPersistentSiteAccessForUrl(tab.url))
    try {
      const frame = await chrome.webNavigation.getFrame({ tabId: tab.id, frameId: 0 })
      if (!frame?.documentId || frame.url !== tab.url) throw new Error('Page changed')
      tab.documentId = frame.documentId
      await injectContentScript(tab)
      if (enabled)
        await chrome.runtime.sendMessage({
          action: 'refreshPersistentSite',
          hostname,
          tabId: tab.id,
        })
    } catch {
      return { kind: 'error', siteName: hostname, message: 'Could not run on this page' }
    }
    const [pageInfo, advancedExpanded] = await Promise.all([
      getPageInfo(tab),
      getAdvancedExpanded(),
    ])
    return {
      kind: 'ready',
      tab,
      hostname,
      enabled,
      features: config.features,
      ...pageInfo,
      advancedExpanded,
    }
  },

  async setEnabled(tab, hostname, enabled, features) {
    if (enabled) return enablePersistently(hostname, features)
    await mutateSite({
      action: 'disablePersistentSite',
      hostname,
      ...targetDocument(tab),
      features,
    })
    return { enabled: false, permissionDenied: false }
  },

  async setFeatures(tab, hostname, enabled, previousFeatures, nextFeatures) {
    await mutateSite({
      action: 'setPersistentFeatures',
      hostname,
      ...targetDocument(tab),
      enabled,
      previousFeatures,
      features: nextFeatures,
    })
  },

  async setTemporary(tab, hostname, enabled, features) {
    const frame = await chrome.webNavigation.getFrame({ tabId: tab.id, frameId: 0 })
    if (!tab.documentId || frame?.documentId !== tab.documentId) throw new Error('Page changed')
    const response = await sendToDocument(tab, {
      action: 'toggleTemporary',
      hostname,
      enabled,
      features,
    })
    if (
      !isRecord(response) ||
      response.success !== true ||
      (enabled && !isRecord(response.temporaryFeatures))
    ) {
      throw new Error('Could not apply temporary changes')
    }
    return enabled ? normalizeFeatures(response.temporaryFeatures) : null
  },

  async openSiteAccess() {
    await chrome.runtime.openOptionsPage()
  },

  async setAdvancedExpanded(expanded) {
    const result = await chrome.storage.sync.get([UI_STATE_KEY])
    const currentUiState = isRecord(result[UI_STATE_KEY]) ? result[UI_STATE_KEY] : {}
    await chrome.storage.sync.set({
      [UI_STATE_KEY]: { ...currentUiState, advancedExpanded: expanded },
    })
  },
}
