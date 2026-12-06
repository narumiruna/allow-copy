import { describe, expect, it } from 'vitest'
import manifest from '../src/manifest.json'

describe('manifest permissions', () => {
  it('limits install-time permissions to the approved APIs', () => {
    expect([...manifest.permissions].sort()).toEqual([
      'activeTab',
      'scripting',
      'storage',
      'webNavigation',
    ])
  })

  it('declares HTTP and HTTPS host permissions as optional only', () => {
    expect([...manifest.optional_host_permissions].sort()).toEqual(['http://*/*', 'https://*/*'])
    expect(manifest).not.toHaveProperty('host_permissions')
    expect(manifest).not.toHaveProperty('content_scripts')
  })
})
