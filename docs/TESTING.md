# Testing Allow Copy

## Automated Checks

Install dependencies and the Playwright Chromium build once:

```bash
npm install
npx playwright install chromium
```

Run the normal repository gate:

```bash
just check
```

Run browser tests against the compiled extension:

```bash
just e2e
```

If the test server's port is in use, choose another port:

```bash
ALLOW_COPY_TEST_PORT=4273 npm run test:e2e
```

### Site state regressions

- Vitest pauses one site's storage write while another site changes. Both orders must preserve the pause, the other site's edit and existing grants.
- Vitest starts a new permission attempt before, during and after cleanup of an older attempt. Only the approved attempt's settings should persist.
- Playwright delays style callbacks until after a feature change. The page must keep the latest selection and cursor settings, even after a repeated update or stylesheet removal.
- Playwright serves the literal hostname `__proto__` from a local fixture. With the production manifest and temporary tab access, it saves a cursor preference while the site is off and checks it after reopening the popup.

## Manual Chrome Check

Use a disposable Chrome profile with no saved Allow Copy settings or host grants. These checks need the real Chrome toolbar popup and optional permission prompt. Do not use the Playwright fixture that pre-grants host access.

1. Run `npm run build:chrome`. In `dist/chrome/manifest.json`, confirm that `options_ui.open_in_tab` is `true` and that [required and optional permissions](../README.md#privacy-and-permissions) are unchanged. In `chrome://extensions/`, enable Developer mode, then use **Load unpacked** to select `dist/chrome`.
2. From the repository root, run `npx tsx test/e2e/server.ts`. Open `http://127.0.0.1:4173/test-restriction.html` and confirm that the page blocks selection, copying, and the context menu.
3. Open the Allow Copy toolbar popup and verify the hostname and detected restrictions. Select **Manage site access** and verify that it opens the manager in a full tab with no sites listed.
4. Repeat from `chrome://extensions/`. Verify that the popup reports an unsupported page, enablement controls are unavailable, and **Manage site access** still opens the manager.

### Temporary enablement

1. On the test page, select **Enable on this page only**. Verify that selection, copying, and the context menu work in the main document. Verify there is no Chrome permission prompt, persistent badge, or new saved setting or grant in **Manage site access**.
2. Close and reopen the popup. Verify **Enabled on this page only** and **Stop on this page** are shown and **Advanced Options** shows the fixes in use without letting you change them. Verify the same URL in a second tab remains restricted.
3. Select **Stop on this page**. Verify that restrictions return without a reload. Enable temporary mode again and add `#test` to the URL. Verify the fixes remain active on this same-document navigation.
4. Reload and verify the fixes stop. Enable temporary mode again, navigate to `http://127.0.0.1:4173/test/fixtures/blocked-interactions.html`, and verify it stays restricted. Go back and verify the original page is restricted too, even if Chrome restores the document from cache. Enable temporary mode once more, close the tab, then open the test URL in a new tab. Verify the fixes are off.

## Permission Lifecycle

### Deny and approve real host access

1. Start with temporary fixes active and no persistent grant. Turn on **Enable for this site**. Verify that Chrome shows an access prompt for this hostname after the worker saves the pending request. A missing prompt or a user-gesture error is a failure. Deny the prompt, even if the popup has closed. Reopen the popup and verify **Enable for this site** stays off and can be retried. Verify **Enabled on this page only** remains and Chrome lists no persistent access for the hostname.
2. Retry **Enable for this site**. Approve the prompt even if the popup closes. Reopen the popup and verify that persistent enablement succeeded, temporary mode ended, and the persistent badge appears. Verify that the fixes and badge persist after reload and that Chrome lists access for the hostname in the extension's site access settings.
3. Check **Advanced Options** one at a time. Verify that turning off a fix returns only that behavior to the site's control. Keep at least one non-default setting and leave text selection enabled for the remaining checks. Reopen the popup and verify the feature and disclosure settings persist.

### Pause and revoke a real grant

1. Open the test page in two tabs and confirm persistent fixes and badges in both. In **Manage site access**, verify the saved preference is on and the row shows Chrome's actual HTTP and HTTPS access separately from that preference.
2. Select **Pause**. Verify the saved preference is off, the grant remains in the manager and in Chrome, and both tabs lose persistent fixes and badges without reloading. Pause changes the synced preference, not the local grant or the configured fixes.
3. Turn **Enable for this site** back on from the site popup. Confirm that the configured fixes were kept and that persistent fixes are active again in both tabs. Leave the preference on so you can test cleanup on live pages and confirm that revocation does not change the saved preference.
4. In **Manage site access**, select **Revoke access on this device**. Compare the manager status with Chrome's site access settings. Verify the grant is gone on this device and the manager still shows the saved preference as on, with no access. If Chrome retains either grant, verify the manager reports the remaining access rather than showing full removal.
5. After the HTTP grant is removed, check both test tabs for returning restrictions and cleared badges before you reload. If Chrome prevents Allow Copy from confirming cleanup, verify the manager tells you to reload affected pages. Reload them and verify persistent fixes do not return. Open the toolbar popup and verify it does not apply fixes just because the synced preference is on.
6. Enable the site again by approving a new Chrome prompt. Verify that the configured fixes were kept. Record the Chrome version, the prompt outcomes, and whether revocation cleaned up open pages before reload or needed the reload fallback.

## Storage Compatibility

Use DevTools only in a disposable extension profile.

- Set a legacy record such as `{ "sites": { "example.com": true } }` and verify all feature defaults load enabled.
- Keep a site disabled after changing feature values and verify those values remain.
- Confirm a failed feature save restores the last confirmed checkbox state.

## Release Artifact

```bash
just clean
just zip
unzip -l dist/chrome/allow-copy-*.zip
```

The ZIP must contain the compiled `manifest.json`, `action/`, `options/`, `background/`, `shared/`, and `images/` paths.

It must not contain TypeScript source, tests, development profiles, or another ZIP.
