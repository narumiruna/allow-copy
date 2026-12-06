import { Badge, Button, Callout, Container, Flex, Heading, Table, Text } from '@radix-ui/themes'
import { VisuallyHidden } from 'radix-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getSiteAccessRows, type SiteAccessRow } from '../lib/site-access'

const ACTIONS = {
  pauseSiteAccess: {
    label: 'Pause',
    progress: 'Pausing fixes for',
    error: 'Could not pause site access.',
  },
  revokeSiteAccess: {
    label: 'Revoke access on this device',
    progress: 'Revoking access for',
    error: 'Could not revoke site access.',
  },
} as const

type SiteAccessAction = keyof typeof ACTIONS

type RowsState =
  | { kind: 'loading'; rows: SiteAccessRow[] | null }
  | { kind: 'error'; rows: null }
  | { kind: 'ready'; rows: SiteAccessRow[]; revision: number }

interface ActionResult {
  ok: boolean
  message: string
}

interface SiteAccessTableProps {
  rows: SiteAccessRow[]
  busy: boolean
  actionRef: (node: HTMLButtonElement | null) => (() => void) | undefined
  onAction: (action: SiteAccessAction, hostname: string) => void
}

function SiteAccessTable({ rows, busy, actionRef, onAction }: SiteAccessTableProps) {
  return (
    <Table.Root variant="surface" size={{ initial: '1', sm: '2' }} aria-busy={busy}>
      <VisuallyHidden.Root asChild>
        <caption>Saved sites and browser access</caption>
      </VisuallyHidden.Root>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Site</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Saved setting</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Browser access</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Actions</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {rows.map(({ hostname, enabled, origins }) => {
          const http = origins.some((origin) => origin.startsWith('http://'))
          const https = origins.some((origin) => origin.startsWith('https://'))
          return (
            <Table.Row key={hostname} align="center">
              <Table.RowHeaderCell className="site-access-hostname">{hostname}</Table.RowHeaderCell>
              <Table.Cell>
                <Badge color={enabled ? 'grass' : 'gray'}>{enabled ? 'On' : 'Off'}</Badge>
              </Table.Cell>
              <Table.Cell>
                <Flex wrap="wrap" gap="1">
                  {http && <Badge color="blue">HTTP</Badge>}
                  {http && https && ' '}
                  {https && <Badge color="blue">HTTPS</Badge>}
                  {!http && !https && <Text color="gray">None</Text>}
                </Flex>
              </Table.Cell>
              <Table.Cell>
                <Flex className="site-access-actions" wrap="wrap" gap="2">
                  <Button
                    ref={actionRef}
                    type="button"
                    variant="soft"
                    aria-label={`${ACTIONS.pauseSiteAccess.label} ${hostname}`}
                    aria-disabled={busy || !enabled}
                    tabIndex={enabled ? undefined : -1}
                    onClick={() => onAction('pauseSiteAccess', hostname)}
                  >
                    {ACTIONS.pauseSiteAccess.label}
                  </Button>
                  <Button
                    ref={actionRef}
                    type="button"
                    variant="soft"
                    color="red"
                    aria-label={`${ACTIONS.revokeSiteAccess.label} for ${hostname}`}
                    aria-disabled={busy || origins.length === 0}
                    tabIndex={origins.length ? undefined : -1}
                    onClick={() => onAction('revokeSiteAccess', hostname)}
                  >
                    {ACTIONS.revokeSiteAccess.label}
                  </Button>
                </Flex>
              </Table.Cell>
            </Table.Row>
          )
        })}
      </Table.Body>
    </Table.Root>
  )
}

export function App() {
  const [state, setState] = useState<RowsState>({ kind: 'loading', rows: null })
  const [progress, setProgress] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<ActionResult | null>(null)
  const revision = useRef(0)
  const mutationInFlight = useRef(false)
  const mounted = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)

  const preserveFocus = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return
    return () => {
      if (node === document.activeElement) heading.current?.focus()
    }
  }, [])

  const refresh = useCallback(async () => {
    const currentRevision = ++revision.current
    setState((current) => ({ kind: 'loading', rows: current.rows }))
    try {
      const rows = await getSiteAccessRows()
      if (currentRevision === revision.current) {
        setState({ kind: 'ready', rows, revision: currentRevision })
      }
    } catch {
      if (currentRevision === revision.current) {
        setState({ kind: 'error', rows: null })
      }
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    const refreshRows = () => void refresh()
    const handleStorageChange: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (
      changes,
      area,
    ) => {
      if (area === 'sync' && Object.hasOwn(changes, 'sites')) refreshRows()
    }

    chrome.storage.onChanged.addListener(handleStorageChange)
    chrome.permissions.onAdded.addListener(refreshRows)
    chrome.permissions.onRemoved.addListener(refreshRows)
    refreshRows()

    return () => {
      mounted.current = false
      revision.current++
      chrome.storage.onChanged.removeListener(handleStorageChange)
      chrome.permissions.onAdded.removeListener(refreshRows)
      chrome.permissions.onRemoved.removeListener(refreshRows)
    }
  }, [refresh])

  async function handleAction(action: SiteAccessAction, hostname: string) {
    // A change event can invalidate the displayed rows before React renders the loading state.
    if (
      mutationInFlight.current ||
      progress !== null ||
      state.kind !== 'ready' ||
      state.revision !== revision.current
    ) {
      return
    }
    const row = state.rows.find((candidate) => candidate.hostname === hostname)
    if (!row || !(action === 'pauseSiteAccess' ? row.enabled : row.origins.length > 0)) return

    mutationInFlight.current = true
    setProgress(`${ACTIONS[action].progress} ${hostname}…`)
    setOutcome(null)
    const failure: ActionResult = { ok: false, message: ACTIONS[action].error }
    let result = failure
    try {
      const response: ActionResult | undefined = await chrome.runtime.sendMessage({
        action,
        hostname,
      })
      if (typeof response?.ok === 'boolean' && typeof response.message === 'string') {
        result = response
      }
    } catch {
      // Still reload after a messaging error because the change may have been applied.
    }
    if (!mounted.current) return
    await refresh()
    if (!mounted.current) return
    mutationInFlight.current = false
    setOutcome(result)
    setProgress(null)
  }

  const busy = state.kind === 'loading' || progress !== null
  const status =
    progress ??
    (state.kind === 'loading'
      ? state.rows === null
        ? 'Loading site access…'
        : 'Refreshing site access…'
      : outcome?.ok
        ? outcome.message
        : null)

  return (
    <main>
      <Container size="3" px={{ initial: '3', sm: '5' }} py={{ initial: '5', sm: '8' }}>
        <Flex direction="column" gap="5">
          <header>
            <Text as="p" size="2" weight="bold" color="grass" mb="2">
              Allow Copy
            </Text>
            <Heading ref={heading} as="h1" size="7" mb="3" tabIndex={-1}>
              Site access
            </Heading>
            <Text as="p" color="gray">
              Allow Copy runs automatically when the saved setting is On and Chrome grants access
              for that site's HTTP or HTTPS connection.
            </Text>
            <Text as="p" color="gray" mt="2">
              Pause turns the saved setting off on devices that sync it and keeps browser access.
              Revoke removes browser access on this device and keeps the saved setting. Use the
              popup on the site to resume or restore access.
            </Text>
          </header>

          <section aria-label="Manage site access">
            <div role="status">
              {status && (
                <Text as="p" mb="3">
                  {status}
                </Text>
              )}
              {state.kind === 'ready' && state.rows.length === 0 && (
                <Text as="p">
                  No saved sites or browser access. Enable a site in the Allow Copy popup to add it
                  here.
                </Text>
              )}
            </div>

            {outcome && !outcome.ok && (
              <Callout.Root role="alert" color="red" mb="3">
                <Callout.Text>{outcome.message}</Callout.Text>
              </Callout.Root>
            )}

            {state.kind === 'error' && (
              <>
                <Callout.Root role="alert" color="red" mb="3">
                  <Callout.Text>Could not load site access.</Callout.Text>
                </Callout.Root>
                <Button ref={preserveFocus} type="button" onClick={() => void refresh()}>
                  Retry
                </Button>
              </>
            )}

            {state.rows && state.rows.length > 0 && (
              <SiteAccessTable
                rows={state.rows}
                busy={busy}
                actionRef={preserveFocus}
                onAction={(action, hostname) => void handleAction(action, hostname)}
              />
            )}
          </section>
        </Flex>
      </Container>
    </main>
  )
}
