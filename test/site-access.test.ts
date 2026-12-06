import { afterEach, describe, expect, it, vi } from 'vitest'
import { getSiteAccessRows, pauseSite, revokeSite } from '../src/lib/site-access'
import { DEFAULT_FEATURES } from '../src/lib/storage'
import { createStorageArea } from './helpers/storage'

const hostname = 'example.com'
const configuredSite = { enabled: true, features: { ...DEFAULT_FEATURES, cursor: false }, extra: 1 }
const sites = { [hostname]: configuredSite, 'legacy.example': true, 'untouched.example': false }
const exampleHttps = 'https://example.com/*'
const subdomainHttps = 'https://sub.example.com/*'
const wildcard = 'https://*.example.com/*'

function setup(initialOrigins = [exampleHttps, subdomainHttps, wildcard]) {
  let origins = initialOrigins
  const getAll = vi.fn(async () => ({ origins }))
  const contains = vi.fn(async () => false)
  const remove = vi.fn(async ({ origins: requested }: { origins: string[] }) => {
    origins = origins.filter((origin) => !requested.includes(origin))
    return true
  })
  const sync = createStorageArea({ sites })
  const session = createStorageArea({
    pendingSiteEnable: {
      [hostname]: { hostname, features: DEFAULT_FEATURES },
      'unrelated.example': { hostname: 'unrelated.example', features: DEFAULT_FEATURES },
    },
  })
  vi.stubGlobal('chrome', { storage: { sync, session }, permissions: { getAll, remove, contains } })
  return { sync, session, getAll, remove, contains }
}

afterEach(() => vi.unstubAllGlobals())

describe('site access management', () => {
  it('lists saved settings independently of exact grants, ignoring wildcard and non-HTTP patterns', async () => {
    setup([
      exampleHttps,
      subdomainHttps,
      wildcard,
      '<all_urls>',
      'file:///*',
      'https://example.com/partial/*',
    ])
    await expect(getSiteAccessRows()).resolves.toEqual([
      { hostname, enabled: true, origins: [exampleHttps] },
      { hostname: 'legacy.example', enabled: true, origins: [] },
      { hostname: 'sub.example.com', enabled: false, origins: [subdomainHttps] },
      { hostname: 'untouched.example', enabled: false, origins: [] },
    ])
  })

  it('pauses without deleting feature settings, unknown fields, or grants', async () => {
    const { sync, session, remove } = setup()
    await pauseSite(hostname)
    expect(sync.snapshot()).toEqual({
      sites: { ...sites, [hostname]: { ...configuredSite, enabled: false } },
    })
    expect(session.snapshot()).toEqual({
      pendingSiteEnable: {
        'unrelated.example': { hostname: 'unrelated.example', features: DEFAULT_FEATURES },
      },
    })
    expect(remove).not.toHaveBeenCalled()
  })

  it('removes only exact grants, keeps saved settings, and verifies current state', async () => {
    const { sync, remove } = setup()
    await expect(revokeSite(hostname)).resolves.toBe(true)
    expect(remove).toHaveBeenCalledExactlyOnceWith({ origins: [exampleHttps] })
    expect(sync.set).not.toHaveBeenCalled()
    expect(await getSiteAccessRows()).toContainEqual({ hostname, enabled: true, origins: [] })
    expect(await getSiteAccessRows()).toContainEqual({
      hostname: 'sub.example.com',
      enabled: false,
      origins: [subdomainHttps],
    })
  })

  it('reports remaining access even if remove reports success', async () => {
    const { getAll, remove } = setup(['http://example.com/*', exampleHttps])
    getAll
      .mockResolvedValueOnce({ origins: ['http://example.com/*', exampleHttps] })
      .mockResolvedValueOnce({ origins: [exampleHttps] })
    await expect(revokeSite(hostname)).resolves.toBe(false)
    expect(remove).toHaveBeenCalledExactlyOnceWith({
      origins: ['http://example.com/*', exampleHttps],
    })
  })

  it('does not report revocation when the browser still covers the origin or refuses removal', async () => {
    const { contains, remove } = setup()
    remove.mockRejectedValueOnce(new Error('refused'))
    await expect(revokeSite(hostname)).resolves.toBe(false)
    contains.mockResolvedValueOnce(true)
    await expect(revokeSite(hostname)).resolves.toBe(false)
  })

  it('propagates storage failure without changing saved settings or grants', async () => {
    const { sync, remove } = setup()
    sync.set.mockRejectedValueOnce(new Error('sync unavailable'))
    await expect(pauseSite(hostname)).rejects.toThrow('sync unavailable')
    expect(sync.snapshot()).toEqual({ sites })
    expect(remove).not.toHaveBeenCalled()
  })
})
