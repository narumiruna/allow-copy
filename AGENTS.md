# Allow Copy guidelines

## Code style

- Write runtime, tests, and Node.js tooling in TypeScript or TSX.
- Add comments only when the intent is not obvious.
- Use Radix UI primitives and themes instead of custom switches, checkboxes, or disclosures.

## Commands

- Use `just check` for local verification and `just help` to find other recipes.

## Boundaries

- Use Extension.js to build the release ZIP instead of maintaining a separate package file list.
- Do not dispatch release workflows, create tags, or publish packages without explicit authorization.

## Security

- Request persistent access only when the user enables a hostname, and only for that hostname; `activeTab` grants temporary access.
- Inject only into supported HTTP and HTTPS pages, and fail safely elsewhere.
- Keep pending enablement in `chrome.storage.session` so the service worker can finish saving if the permission prompt closes the popup.
- Do not add analytics, remote services, or browsing-data collection.

## Testing

- Add regression coverage for changes to storage compatibility, permission lifecycle, mutation rollback, or content injection.
- Use fakes for storage and permission APIs in unit tests.
- Keep Playwright tests local and network-independent.
- Keep `installContentScript` self-contained for Chrome serialization; move runtime dependencies outside it only if `just e2e` proves the production build still works.
- Use `test-restriction.html` and `test/fixtures/blocked-interactions.html` for interaction regressions.
