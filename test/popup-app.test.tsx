// @vitest-environment jsdom

import { Theme } from '@radix-ui/themes'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { App } from '../src/popup/App'
import type {
  EnabledMutationResult,
  PopupApi,
  PopupLoadState,
  ReadyPopupState,
} from '../src/popup/popup-controller'

const readyState: ReadyPopupState = {
  kind: 'ready',
  tab: { id: 7, url: 'https://example.com/article', documentId: 'article-document' },
  hostname: 'example.com',
  enabled: false,
  temporaryFeatures: null,
  features: {
    textSelection: true,
    contextMenu: true,
    copyPaste: true,
    cursor: true,
  },
  detectionResults: {
    cssRestrictions: { userSelect: true, pointerEvents: false, cursor: false },
    jsRestrictions: { contextmenu: true, selectstart: false, copy: false },
  },
  advancedExpanded: false,
}

function createApi(overrides: Partial<PopupApi> = {}): PopupApi {
  return {
    load: vi.fn(async () => readyState),
    setEnabled: vi.fn(async (_tab, _hostname, enabled) => ({
      enabled,
      permissionDenied: false,
    })),
    setFeatures: vi.fn(async () => undefined),
    setAdvancedExpanded: vi.fn(async () => undefined),
    setTemporary: vi.fn(async (_tab, _hostname, enabled, features) => (enabled ? features : null)),
    openSiteAccess: vi.fn(async () => undefined),
    ...overrides,
  }
}

function renderApp(api: PopupApi) {
  return render(
    <Theme accentColor="grass" grayColor="slate">
      <App api={api} />
    </Theme>,
  )
}

describe('popup application', () => {
  it('exposes a labeled switch and keyboard-operable advanced options', async () => {
    const user = userEvent.setup()
    renderApp(createApi())

    expect(await screen.findByRole('switch', { name: 'Enable for this site' })).toBeVisible()

    const advanced = screen.getByRole('button', { name: 'Advanced Options' })
    advanced.focus()
    await user.keyboard('{Enter}')

    expect(advanced).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('checkbox', { name: 'Enable text selection' })).toBeVisible()
  })

  it('keeps the requested switch state visible while saving', async () => {
    let finish: (() => void) | undefined
    const api = createApi({
      setEnabled: vi.fn(
        (): Promise<EnabledMutationResult> =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                enabled: true,
                permissionDenied: false,
              })
          }),
      ),
    })
    const user = userEvent.setup()
    renderApp(api)

    const toggle = await screen.findByRole('switch', { name: 'Enable for this site' })
    await user.click(toggle)

    expect(toggle).toBeChecked()
    expect(toggle).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Saving…')

    finish?.()
    await waitFor(() => expect(toggle).not.toBeDisabled())
    expect(screen.getByRole('status')).toHaveTextContent('Enabled for this site')
  })

  it('rolls back a feature toggle when saving fails', async () => {
    const api = createApi({
      setFeatures: vi.fn(async () => {
        throw new Error('simulated storage failure')
      }),
    })
    const user = userEvent.setup()
    renderApp(api)

    await user.click(await screen.findByRole('button', { name: 'Advanced Options' }))
    const feature = screen.getByRole('checkbox', { name: 'Enable text selection' })
    await user.click(feature)

    await waitFor(() => expect(feature).toBeChecked())
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save feature settings')
  })

  it('shows permission recovery guidance when the popup survives denial', async () => {
    const user = userEvent.setup()
    renderApp(
      createApi({
        setEnabled: vi.fn(async () => ({ enabled: false, permissionDenied: true })),
      }),
    )
    const toggle = await screen.findByRole('switch', { name: 'Enable for this site' })
    await user.click(toggle)
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(toggle).not.toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Allow this site in the browser prompt to keep it enabled',
    )
  })

  it('starts and stops temporary fixes without changing the site switch or saved features', async () => {
    const user = userEvent.setup()
    const temporaryFeatures = { ...readyState.features, cursor: false }
    const setTemporary = vi.fn<PopupApi['setTemporary']>(async (_tab, _hostname, enabled) =>
      enabled ? temporaryFeatures : null,
    )
    const api = createApi({
      load: vi.fn(async () => ({ ...readyState, advancedExpanded: true })),
      setTemporary,
    })
    renderApp(api)

    await user.click(await screen.findByRole('button', { name: 'Enable on this page only' }))

    const stop = await screen.findByRole('button', { name: 'Stop on this page' })
    const toggle = screen.getByRole('switch', { name: 'Enable for this site' })
    const cursor = screen.getByRole('checkbox', { name: 'Restore cursor styles' })
    expect(screen.getByRole('status')).toHaveTextContent('Enabled on this page only')
    expect(toggle).not.toBeChecked()
    expect(cursor).not.toBeChecked()
    expect(cursor).toBeDisabled()
    expect(screen.getByText('Stop temporary fixes to change options')).toBeVisible()

    await user.click(stop)

    expect(await screen.findByRole('button', { name: 'Enable on this page only' })).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent('Disabled for this site')
    expect(toggle).not.toBeChecked()
    expect(cursor).toBeChecked()
    expect(cursor).toBeEnabled()
    expect(setTemporary.mock.calls).toEqual([
      [readyState.tab, readyState.hostname, true, readyState.features],
      [readyState.tab, readyState.hostname, false, readyState.features],
    ])
    expect(api.setEnabled).not.toHaveBeenCalled()
    expect(api.setFeatures).not.toHaveBeenCalled()
  })

  it('keeps temporary fixes active when promotion to persistent access is denied', async () => {
    const user = userEvent.setup()
    const temporaryFeatures = { ...readyState.features, cursor: false }
    const api = createApi({
      load: vi.fn(async () => ({ ...readyState, temporaryFeatures, advancedExpanded: true })),
      setEnabled: vi.fn(async () => ({ enabled: false, permissionDenied: true })),
    })
    renderApp(api)

    await screen.findByRole('button', { name: 'Stop on this page' })
    const toggle = screen.getByRole('switch', { name: 'Enable for this site' })
    await user.click(toggle)

    expect(
      await screen.findByText('Allow this site in the browser prompt to keep it enabled'),
    ).toBeVisible()
    expect(toggle).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Stop on this page' })).toBeEnabled()
    const cursor = screen.getByRole('checkbox', { name: 'Restore cursor styles' })
    expect(cursor).not.toBeChecked()
    expect(cursor).toBeDisabled()
    expect(api.setEnabled).toHaveBeenCalledExactlyOnceWith(
      readyState.tab,
      readyState.hostname,
      true,
      readyState.features,
    )
    expect(api.setTemporary).not.toHaveBeenCalled()
  })

  it('restores the switch and allows retry after an enablement save fails', async () => {
    const user = userEvent.setup()
    renderApp(
      createApi({
        setEnabled: vi.fn(async () => {
          throw new Error('save failed')
        }),
      }),
    )
    const toggle = await screen.findByRole('switch', { name: 'Enable for this site' })
    await user.click(toggle)
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(toggle).not.toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save site setting')
  })

  it('keeps unavailable detection state across successful mutations', async () => {
    const unavailableState: ReadyPopupState = {
      ...readyState,
      detectionResults: null,
    }
    const user = userEvent.setup()
    renderApp(createApi({ load: vi.fn(async () => unavailableState) }))

    expect(await screen.findByText('Restriction details are unavailable')).toBeVisible()

    const toggle = screen.getByRole('switch', { name: 'Enable for this site' })
    await user.click(toggle)
    await waitFor(() => expect(toggle).not.toBeDisabled())
    expect(screen.getByText('Restriction details are unavailable')).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Advanced Options' }))
    await user.click(screen.getByRole('checkbox', { name: 'Enable text selection' }))
    await waitFor(() => expect(toggle).not.toBeDisabled())
    expect(screen.getByText('Restriction details are unavailable')).toBeVisible()
  })

  it('opens the site access manager from the popup', async () => {
    const user = userEvent.setup()
    const api = createApi()
    renderApp(api)

    await user.click(screen.getByRole('button', { name: 'Manage site access' }))

    expect(api.openSiteAccess).toHaveBeenCalledExactlyOnceWith()
  })

  it('disables the primary action on unsupported pages', async () => {
    renderApp(
      createApi({
        load: vi.fn(
          async (): Promise<PopupLoadState> => ({
            kind: 'unsupported',
            siteName: 'Unsupported page',
            message: 'Not available on this page',
          }),
        ),
      }),
    )

    expect(await screen.findByText('Unsupported page')).toBeVisible()
    expect(screen.getByRole('switch', { name: 'Enable for this site' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Not available on this page')
  })
})
