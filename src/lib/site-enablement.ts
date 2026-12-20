import type { FeatureSettings, PendingSiteEnable } from '../types/extension'
import { getExactPermissionHostname } from './site-permissions'
import { normalizeFeatures, type StorageAreaLike, setSiteConfig } from './storage'

export const PENDING_SITE_ENABLE_KEY = 'pendingSiteEnable'

function getSessionStorage(): StorageAreaLike {
  return chrome.storage.session
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getHostnamesFromOrigins(origins: readonly string[] = []): string[] {
  const hostnames = new Set<string>()

  for (const origin of origins) {
    const hostname = getExactPermissionHostname(origin)
    if (hostname) hostnames.add(hostname)
  }

  return [...hostnames]
}

async function getPendingSiteEnablements(
  storageArea: StorageAreaLike,
): Promise<Record<string, unknown>> {
  const result = await storageArea.get([PENDING_SITE_ENABLE_KEY])
  return isRecord(result[PENDING_SITE_ENABLE_KEY]) ? result[PENDING_SITE_ENABLE_KEY] : {}
}

export async function setPendingSiteEnable(
  hostname: string,
  features: FeatureSettings,
  storageArea: StorageAreaLike = getSessionStorage(),
  attempt?: string,
): Promise<void> {
  const pending = await getPendingSiteEnablements(storageArea)
  const entry = {
    hostname,
    features: normalizeFeatures(features),
    ...(attempt && { attempt }),
  }
  await storageArea.set({ [PENDING_SITE_ENABLE_KEY]: { ...pending, [hostname]: entry } })
}

export async function getPendingSiteEnable(
  hostname: string,
  storageArea: StorageAreaLike = getSessionStorage(),
): Promise<PendingSiteEnable | null> {
  const pending = await getPendingSiteEnablements(storageArea)
  if (!Object.hasOwn(pending, hostname)) return null
  const candidate = pending[hostname]
  if (!isRecord(candidate) || candidate.hostname !== hostname) return null

  return {
    hostname,
    features: normalizeFeatures(candidate.features),
    ...(typeof candidate.attempt === 'string' && { attempt: candidate.attempt }),
  }
}

export async function clearPendingSiteEnable(
  hostname: string,
  storageArea: StorageAreaLike = getSessionStorage(),
  attempt?: string,
): Promise<void> {
  const pending = await getPendingSiteEnablements(storageArea)
  if (!Object.hasOwn(pending, hostname)) return
  const current = pending[hostname]
  if (
    attempt !== undefined &&
    (!isRecord(current) || current.hostname !== hostname || current.attempt !== attempt)
  )
    return

  delete pending[hostname]
  await storageArea.set({ [PENDING_SITE_ENABLE_KEY]: pending })
}

export async function finalizePendingSiteEnables(
  origins: readonly string[],
  sessionStorage: StorageAreaLike = chrome.storage.session,
  syncStorage: StorageAreaLike = chrome.storage.sync,
): Promise<string[]> {
  const finalizedHostnames: string[] = []

  for (const hostname of getHostnamesFromOrigins(origins)) {
    const pending = await getPendingSiteEnable(hostname, sessionStorage)
    if (!pending) continue

    await setSiteConfig(hostname, { enabled: true, features: pending.features }, syncStorage)
    await clearPendingSiteEnable(hostname, sessionStorage)
    finalizedHostnames.push(hostname)
  }

  return finalizedHostnames
}
