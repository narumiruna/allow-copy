# Allow Copy

Allow Copy is a privacy-first Chrome extension that restores copying, text selection, right-click menus, and normal cursor behavior on sites that disable them.

## Features

- Restore copying on the current page only, or opt in per hostname with no broad install-time host access.
- Restore text selection, context menus, copy and cut operations, and cursor styles independently.
- Detect common CSS and JavaScript restrictions.
- Apply changes to **Advanced Options** immediately on enabled sites and save them per site in `chrome.storage.sync`.
- Show a badge for persistent enablement.
- Manage saved site settings and Chrome access separately.
- Preserve legacy boolean site settings through automatic normalization and migration.

## Install From Source

Requirements:

- Node.js `^22.22.2 || ^24.15.0 || >=26.0.0` (22.22.2+ within Node 22, 24.15.0+ within Node 24, or Node 26+).
- npm 10.9 or later.

```bash
npm install
npm run build:chrome
```

Open `chrome://extensions/`, enable Developer mode, choose **Load unpacked**, and select `dist/chrome`.

## Usage

Open an HTTP or HTTPS page, then open the Allow Copy toolbar popup.

### Enable on this page only

Select **Enable on this page only** to apply the site's saved fixes, or the defaults if there are none. This does not request lasting access or change saved settings. While the popup shows **Enabled on this page only**, **Advanced Options** shows which fixes are in use without editing them.

Temporary fixes apply only to the main page, not to embedded frames. Select **Stop on this page** to stop them. They also stop when you reload, navigate to a different document, or close the tab. Going back does not restore them. In-page navigation that keeps the same document, such as following a section link, keeps them active. Other tabs are not affected.

### Enable for this site

Turn on **Enable for this site** and approve Chrome's access prompt for that hostname. Use **Advanced Options** to choose which fixes to apply and save for that site.

The popup can close during the prompt. Allow Copy completes enablement after Chrome grants access. If you were using temporary fixes, they continue until persistent enablement succeeds. Denying the prompt leaves temporary fixes active.

### Manage site access

Select **Manage site access** to open the manager in a full tab. For each hostname, it shows the saved preference separately from Chrome access on this device: HTTP, HTTPS, both, or neither. It includes saved sites without access and exact hostname grants without saved settings.

- **Pause** turns off the synced site preference, so it also turns off the site on other devices that sync these settings. It keeps the site's configured fixes and Chrome access, and stops persistent fixes and clears badges on open pages without a reload. Resume from the site popup.
- **Revoke access on this device** removes only Chrome's exact grants for that hostname on this device. It keeps the saved on/off preference and configured fixes, does not turn off the site on other devices, and does not stop separate temporary use. If Allow Copy cannot confirm that it removed persistent fixes from open pages, reload the affected pages.

Protected browser pages and the Chrome Web Store do not support page or site enablement. **Manage site access** is still available from the popup.

## Privacy and Permissions

Allow Copy does not collect, transmit, or analyze browsing data. Temporary enablement and site access management add no browser permissions.

The required permissions are:

- `activeTab` for detecting restrictions and applying temporary fixes on the current page when you open the toolbar popup.
- `storage` for per-site settings and pending permission state.
- `scripting` for the compiled content function.
- `webNavigation` for restoring behavior after navigation on enabled sites.

HTTP and HTTPS access remains in `optional_host_permissions`. Allow Copy requests access only for the hostname you enable with **Enable for this site**. A synced on preference alone does not apply persistent fixes without a local grant.

## Development

The extension uses Extension.js, React, strict TypeScript, and Radix UI Primitives, Themes, Colors, and Icons.

```bash
just help
just dev
just check
just e2e
just zip
just clean
```

Equivalent npm commands are available in `package.json`.

Extension.js writes production output to `dist/chrome`.

`just zip` creates `dist/chrome/allow-copy-<version>.zip` for Chrome Web Store upload.

## Releases

Add a Changeset to a pull request when the change should appear in release notes:

```bash
npm run changeset -- --patch allow-copy -m "Describe the user-facing fix."
```

Use `--minor` for a new feature or `--major` for a breaking change. Commit the generated `.changeset/*.md` file. Changesets uses the largest pending bump for the next release.

Pushes to `main` create or update the **chore(release): version Allow Copy** pull request. That pull request generates `CHANGELOG.md` and synchronizes `package.json`, `package-lock.json`, and `src/manifest.json`.

After you merge the release pull request, **Release** checks the extension, attaches `allow-copy-X.Y.Z.zip` to the stable GitHub Release, and submits that ZIP to the Chrome Web Store. The store publishes the update after approval. The workflow does not publish to npm.

See [Chrome Web Store setup and recovery](CHROMEWEBSTORE.md#publisher-setup) for the required GitHub and Google Cloud configuration.

To preview a release in a disposable checkout with pending Changesets, run `npm run version:release` and `just zip`. The version command consumes the pending Changeset files locally but does not commit, tag, or publish.

## Testing

```bash
npm test
npm run typecheck
npm run build:chrome
npm run test:e2e
```

Vitest covers shared behavior and React state transitions.

Playwright builds and loads `dist/chrome`, then exercises only local fixtures so the suite does not depend on external sites.

See [`docs/TESTING.md`](docs/TESTING.md) for manual and automated coverage.

## Architecture

```text
src/
├── manifest.json
├── background.ts
├── content/install-content-script.ts
├── images/
├── lib/
├── popup/
└── types/
```

- `src/background.ts` queues changes to saved sites and pending permission requests, updates badges, and injects enabled sites after navigation. The queue orders changes on this device, not across Chrome Sync devices.
- `src/lib/site-mutations.ts` handles popup requests in that queue, including document checks and rollback.
- `src/content/install-content-script.ts` is a self-contained function compiled and serialized through `chrome.scripting.executeScript({ func })`.
- `src/lib/storage.ts` preserves the existing sync schema and migrates legacy boolean entries.
- `src/popup/` requests site access after the worker saves the pending attempt. The worker can finish saving after the popup closes.
- `src/manifest.json` remains Chrome Manifest V3 with optional HTTP and HTTPS host access.

## Known Limitations

- Chrome internal pages and other protected extension pages cannot be modified.
- `pointer-events: none` is detected but not currently overridden.
- Sites with DRM or browser-enforced restrictions may remain unavailable.

## License

[MIT](LICENSE)
