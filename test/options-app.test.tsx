// @vitest-environment jsdom

import { Theme } from '@radix-ui/themes'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSiteAccessRows, type SiteAccessRow } from '../src/lib/site-access'
import { App } from '../src/options/App'

vi.mock('../src/lib/site-access', () => ({ getSiteAccessRows: vi.fn() }))

function fakeEvent<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>()
  return {
    addListener: (listener: (...args: Args) => void) => listeners.add(listener),
    removeListener: (listener: (...args: Args) => void) => listeners.delete(listener),
    emit: (...args: Args) => {
      for (const listener of listeners) listener(...args)
    },
    listeners,
  }
}

const storageChanged = fakeEvent<[Record<string, chrome.storage.StorageChange>, string]>()
const permissionsAdded = fakeEvent<[chrome.permissions.Permissions]>()
const permissionsRemoved = fakeEvent<[chrome.permissions.Permissions]>()
const sendMessage = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; message: string }>>()
const load = vi.mocked(getSiteAccessRows)
const example: SiteAccessRow = {
  hostname: 'example.com',
  enabled: true,
  origins: ['http://example.com/*', 'https://example.com/*'],
}

function renderApp() {
  return render(
    <Theme accentColor="grass" grayColor="slate">
      <App />
    </Theme>,
  )
}

function revokeButton(hostname: string) {
  return screen.getByRole('button', { name: `Revoke access on this device for ${hostname}` })
}

beforeEach(() => {
  load.mockReset().mockResolvedValue([example])
  sendMessage.mockReset()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('chrome', {
    storage: { onChanged: storageChanged },
    permissions: { onAdded: permissionsAdded, onRemoved: permissionsRemoved },
    runtime: { sendMessage },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('site access options', () => {
  it('announces loading and shows the saved setting separately from HTTP and HTTPS grants', async () => {
    load.mockResolvedValue([
      example,
      { hostname: 'http.test', enabled: false, origins: ['http://http.test/*'] },
      { hostname: 'https.test', enabled: false, origins: ['https://https.test/*'] },
      { hostname: 'no-access.test', enabled: true, origins: [] },
    ])
    renderApp()

    expect(screen.getByRole('status')).toHaveTextContent('Loading site access…')
    expect(
      await screen.findByRole('table', { name: 'Saved sites and browser access' }),
    ).toBeVisible()

    const http = within(screen.getByRole('row', { name: /^http\.test/ }))
    expect(http.getByRole('rowheader')).toHaveTextContent('http.test')
    expect(http.getByRole('cell', { name: 'Off' })).toBeVisible()
    expect(http.getByRole('cell', { name: 'HTTP' })).toBeVisible()
    expect(http.getByRole('button', { name: 'Pause http.test' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    const https = within(screen.getByRole('row', { name: /^https\.test/ }))
    expect(https.getByRole('cell', { name: 'HTTPS' })).toBeVisible()
    expect(
      within(screen.getByRole('row', { name: /^example\.com/ })).getByRole('cell', {
        name: 'HTTP HTTPS',
      }),
    ).toBeVisible()
    const noAccess = within(screen.getByRole('row', { name: /^no-access\.test/ }))
    expect(noAccess.getByRole('cell', { name: 'On' })).toBeVisible()
    expect(noAccess.getByRole('cell', { name: 'None' })).toBeVisible()
    expect(revokeButton('no-access.test')).toHaveAttribute('aria-disabled', 'true')
  })

  it('pauses with the keyboard and blocks other actions until the rows refresh', async () => {
    const message = Promise.withResolvers<{ ok: boolean; message: string }>()
    const refreshed = Promise.withResolvers<SiteAccessRow[]>()
    sendMessage.mockReturnValue(message.promise)
    const user = userEvent.setup()
    renderApp()

    const pause = await screen.findByRole('button', { name: 'Pause example.com' })
    pause.focus()
    await user.keyboard('{Enter}')
    expect(sendMessage).toHaveBeenCalledWith({ action: 'pauseSiteAccess', hostname: 'example.com' })
    expect(screen.getByRole('status')).toHaveTextContent('Pausing fixes for example.com…')
    expect(revokeButton('example.com')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(revokeButton('example.com'))
    expect(sendMessage).toHaveBeenCalledTimes(1)

    load.mockReturnValueOnce(refreshed.promise)
    await act(() => message.resolve({ ok: true, message: 'Paused fixes for example.com.' }))
    expect(load).toHaveBeenCalledTimes(2)
    expect(revokeButton('example.com')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(revokeButton('example.com'))
    expect(sendMessage).toHaveBeenCalledTimes(1)

    await act(() => refreshed.resolve([{ ...example, enabled: false }]))
    expect(screen.getByRole('status')).toHaveTextContent('Paused fixes for example.com.')
    expect(pause).toHaveFocus()
    expect(pause).toHaveAttribute('aria-disabled', 'true')
    expect(revokeButton('example.com')).toHaveAttribute('aria-disabled', 'false')
    expect(screen.getByRole('cell', { name: 'Off' })).toBeVisible()
    expect(screen.getByRole('cell', { name: 'HTTP HTTPS' })).toBeVisible()
  })

  it('reports a failed revoke and shows any access Chrome still grants', async () => {
    sendMessage.mockResolvedValue({ ok: false, message: 'Chrome still grants some access.' })
    const user = userEvent.setup()
    renderApp()
    await screen.findByRole('table')
    load.mockResolvedValue([{ ...example, origins: ['https://example.com/*'] }])

    await user.click(revokeButton('example.com'))

    expect(sendMessage).toHaveBeenCalledWith({
      action: 'revokeSiteAccess',
      hostname: 'example.com',
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Chrome still grants some access.')
    expect(screen.getByRole('cell', { name: 'On' })).toBeVisible()
    expect(screen.getByRole('cell', { name: 'HTTPS' })).toBeVisible()
    expect(screen.queryByText('HTTP')).not.toBeInTheDocument()
  })

  it('moves focus back to the heading when revoking removes a grant-only row', async () => {
    load.mockResolvedValue([{ ...example, enabled: false }])
    sendMessage.mockResolvedValue({ ok: true, message: 'Revoked access to example.com.' })
    const user = userEvent.setup()
    renderApp()
    await screen.findByRole('table')
    load.mockResolvedValue([])

    revokeButton('example.com').focus()
    await user.keyboard('{Enter}')

    expect(screen.getByRole('status')).toHaveTextContent('No saved sites or browser access.')
    expect(screen.getByRole('heading', { name: 'Site access' })).toHaveFocus()
  })

  it('uses the latest snapshot after storage and permission events', async () => {
    const older = Promise.withResolvers<SiteAccessRow[]>()
    const { unmount } = renderApp()
    await screen.findByRole('cell', { name: 'On' })

    act(() => {
      storageChanged.emit({ sites: {} }, 'session')
      storageChanged.emit({ unrelated: {} }, 'sync')
    })
    expect(load).toHaveBeenCalledTimes(1)

    load.mockResolvedValueOnce([{ ...example, enabled: false }])
    await act(() => storageChanged.emit({ sites: {} }, 'sync'))
    expect(screen.getByRole('cell', { name: 'Off' })).toBeVisible()

    load.mockReturnValueOnce(older.promise)
    act(() => permissionsAdded.emit({ origins: ['http://example.com/*'] }))
    expect(screen.getByRole('status')).toHaveTextContent('Refreshing site access…')
    fireEvent.click(revokeButton('example.com'))
    expect(sendMessage).not.toHaveBeenCalled()

    load.mockResolvedValueOnce([{ ...example, enabled: false, origins: [] }])
    await act(() => permissionsRemoved.emit({ origins: example.origins }))
    expect(screen.getByRole('cell', { name: 'None' })).toBeVisible()
    await act(() => older.resolve([example]))
    expect(screen.getByRole('cell', { name: 'Off' })).toBeVisible()
    expect(screen.getByRole('cell', { name: 'None' })).toBeVisible()

    unmount()
    expect(storageChanged.listeners.size).toBe(0)
    expect(permissionsAdded.listeners.size).toBe(0)
    expect(permissionsRemoved.listeners.size).toBe(0)
  })

  it('allows a retry after a load failure and explains the empty state', async () => {
    load.mockRejectedValueOnce(new Error('Storage unavailable')).mockResolvedValueOnce([])
    const user = userEvent.setup()
    renderApp()

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load site access.')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('No saved sites or browser access.'),
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
