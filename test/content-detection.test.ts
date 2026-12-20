// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { installContentScript } from '../src/content/install-content-script'
import { DEFAULT_FEATURES } from '../src/lib/storage'

const properties = ['oncontextmenu', 'onselectstart', 'oncopy', 'oncut', 'onpaste'] as const
const originalDescriptors = new Map(
  properties.map((key) => [key, Object.getOwnPropertyDescriptor(document, key)]),
)
let messageListener: (request: unknown, sender: unknown, respond: (value: unknown) => void) => void

function send(request: unknown) {
  const respond = vi.fn()
  messageListener(request, {}, respond)
  return respond.mock.calls[0]?.[0]
}

afterEach(() => {
  send({
    action: 'toggleSite',
    hostname: window.location.hostname,
    enabled: false,
    features: DEFAULT_FEATURES,
  })
  for (const key of properties) {
    const descriptor = originalDescriptors.get(key)
    if (descriptor) Object.defineProperty(document, key, descriptor)
    else Reflect.deleteProperty(document, key)
  }
  Reflect.deleteProperty(window, '__allowCopyInjected')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function install() {
  // Isolate the permanent visibility listener; detection itself remains real.
  vi.spyOn(document, 'addEventListener').mockImplementation(() => undefined)
  vi.stubGlobal('chrome', {
    storage: { sync: { get: vi.fn(async () => ({ sites: {} })) } },
    runtime: {
      onMessage: {
        addListener: (listener: typeof messageListener) => {
          messageListener = listener
        },
      },
    },
  })
  installContentScript()
  await Promise.resolve()
}

describe('content restriction detection', () => {
  it('reports all three JavaScript restrictions and caches them across enablement', async () => {
    for (const key of properties) {
      Object.defineProperty(document, key, { configurable: true, value: () => false })
    }
    await install()
    const before = send({ action: 'getDetectionInfo' })
    expect(before).toMatchObject({
      detectionResults: {
        jsRestrictions: { contextmenu: true, selectstart: true, copy: true },
      },
    })

    send({
      action: 'toggleSite',
      hostname: window.location.hostname,
      enabled: true,
      features: DEFAULT_FEATURES,
    })
    expect(document.oncontextmenu).toBeNull()
    expect(send({ action: 'getDetectionInfo' })).toEqual(before)
  })

  it('keeps temporary fixes through a persistent pause and drops them on pagehide', async () => {
    await install()
    const hostname = window.location.hostname
    const temporary = {
      action: 'toggleTemporary',
      hostname,
      enabled: true,
      features: DEFAULT_FEATURES,
    }
    expect(send(temporary)).toMatchObject({ success: true, temporaryFeatures: DEFAULT_FEATURES })
    expect(send({ action: 'toggleSite', hostname, enabled: false })).toEqual({ success: true })
    expect(send({ action: 'getDetectionInfo' })).toMatchObject({
      temporaryFeatures: DEFAULT_FEATURES,
    })
    window.dispatchEvent(new Event('pagehide'))
    expect(send(temporary)).toBeUndefined()
    window.dispatchEvent(new Event('pageshow'))
    expect(send({ action: 'getDetectionInfo' })).toMatchObject({ temporaryFeatures: null })
  })

  it('replaces temporary fixes when the authorized persistent fixes apply', async () => {
    await install()
    const hostname = window.location.hostname
    send({ action: 'toggleTemporary', hostname, enabled: true, features: DEFAULT_FEATURES })
    expect(
      send({ action: 'toggleSite', hostname, enabled: true, features: DEFAULT_FEATURES }),
    ).toEqual({ success: true })
    expect(send({ action: 'getDetectionInfo' })).toMatchObject({ temporaryFeatures: null })
    expect(document.getElementById('allow-copy-style')).not.toBeNull()
  })

  it.each(['change', 'repeat', 'disable', 'pagehide'])(
    'handles a late head after %s',
    async (action) => {
      await install()
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        frames.push(callback),
      )
      const hostname = window.location.hostname
      const initial = {
        action: 'toggleSite',
        hostname,
        enabled: true,
        features: { ...DEFAULT_FEATURES, cursor: false },
      }
      const head = document.head
      head.remove()
      try {
        expect(send(initial)).toEqual({ success: true })
        expect(frames.length).toBeGreaterThan(0)
      } finally {
        document.documentElement.prepend(head)
      }
      const changed = { ...initial, features: { ...DEFAULT_FEATURES, textSelection: false } }
      if (action === 'change')
        expect(send({ ...changed, action: 'updateFeatures' })).toEqual({ success: true })
      if (action === 'repeat') send(initial)
      if (action === 'disable') send({ ...initial, enabled: false })
      if (action === 'pagehide') window.dispatchEvent(new Event('pagehide'))
      for (const frame of frames.splice(0)) frame(0)
      if (action === 'change') send(changed)
      const styles = document.querySelectorAll('#allow-copy-style')
      if (action === 'disable' || action === 'pagehide') {
        expect(styles).toHaveLength(0)
      } else {
        expect(styles).toHaveLength(1)
        expect(styles[0].textContent?.includes('user-select: text')).toBe(action === 'repeat')
        expect(styles[0].textContent?.includes('cursor: auto')).toBe(action === 'change')
      }
    },
  )

  it('reads cut and paste getters once even though they are not reported restrictions', async () => {
    const cut = vi.fn(() => null)
    const paste = vi.fn(() => null)
    Object.defineProperty(document, 'oncut', { configurable: true, get: cut })
    Object.defineProperty(document, 'onpaste', { configurable: true, get: paste })
    await install()
    expect(send({ action: 'getDetectionInfo' })).toMatchObject({
      detectionResults: {
        jsRestrictions: { contextmenu: false, selectstart: false, copy: false },
      },
    })
    expect(cut).toHaveBeenCalledTimes(1)
    expect(paste).toHaveBeenCalledTimes(1)
    send({ action: 'getDetectionInfo' })
    expect(cut).toHaveBeenCalledTimes(1)
  })
})
