import { clearPendingSiteEnable } from './site-enablement'
import { getExactPermissionHostname, getPermissionOriginsForHostname } from './site-permissions'
import { getRawSites, normalizeSiteConfig, setSiteConfig } from './storage'

export interface SiteAccessRow {
  hostname: string
  enabled: boolean
  origins: string[]
}

export async function getSiteAccessRows(): Promise<SiteAccessRow[]> {
  const [sites, { origins = [] }] = await Promise.all([getRawSites(), chrome.permissions.getAll()])
  const rows = new Map<string, SiteAccessRow>()
  for (const [hostname, saved] of Object.entries(sites)) {
    if (!getPermissionOriginsForHostname(hostname).length) continue
    rows.set(hostname, { hostname, enabled: normalizeSiteConfig(saved).enabled, origins: [] })
  }
  for (const origin of origins) {
    const hostname = getExactPermissionHostname(origin)
    if (!hostname) continue
    const row = rows.get(hostname) ?? { hostname, enabled: false, origins: [] }
    row.origins.push(origin)
    rows.set(hostname, row)
  }
  return [...rows.values()].sort((a, b) => a.hostname.localeCompare(b.hostname))
}

export async function pauseSite(hostname: string): Promise<void> {
  await clearPendingSiteEnable(hostname)
  await setSiteConfig(hostname, { enabled: false })
}

export async function revokeSite(hostname: string): Promise<boolean> {
  await clearPendingSiteEnable(hostname)
  const exact = getPermissionOriginsForHostname(hostname)
  const before = (await chrome.permissions.getAll()).origins ?? []
  const remove = exact.filter((origin) => before.includes(origin))
  if (remove.length) {
    try {
      await chrome.permissions.remove({ origins: remove })
    } catch {
      // The live grants below are authoritative, including partial removal.
    }
  }
  const remaining = await chrome.permissions.getAll()
  if (remaining.origins?.some((origin) => exact.includes(origin))) return false
  return !(
    await Promise.all(exact.map((origin) => chrome.permissions.contains({ origins: [origin] })))
  ).some(Boolean)
}
