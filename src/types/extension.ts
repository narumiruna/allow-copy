export const FEATURE_KEYS = ['textSelection', 'contextMenu', 'copyPaste', 'cursor'] as const

export type FeatureKey = (typeof FEATURE_KEYS)[number]

export type FeatureSettings = Record<FeatureKey, boolean>

export interface SiteConfig {
  enabled: boolean
  features: FeatureSettings
}

export interface CssRestrictions {
  userSelect: boolean
  pointerEvents: boolean
  cursor: boolean
}

export interface JavaScriptRestrictions {
  contextmenu: boolean
  selectstart: boolean
  copy: boolean
}

export interface DetectionResults {
  cssRestrictions: CssRestrictions
  jsRestrictions: JavaScriptRestrictions
}

export interface PendingSiteEnable {
  attempt?: string
  hostname: string
  features: FeatureSettings
}

export interface SiteDocument {
  tabId: number
  documentId: string
}

export type SiteMutation = { hostname: string } & (
  | { action: 'beginPersistentEnable'; attempt: string; features: FeatureSettings }
  | { action: 'cancelPersistentEnable'; attempt: string }
  | (SiteDocument & { action: 'disablePersistentSite'; features: FeatureSettings })
  | (SiteDocument & {
      action: 'setPersistentFeatures'
      enabled: boolean
      previousFeatures: FeatureSettings
      features: FeatureSettings
    })
)

export interface RequestedTab {
  documentId?: string
  id: number
  url: string
}
